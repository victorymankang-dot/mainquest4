// LLM-as-judge: after an answer finishes, ask the same server/key/model to grade it (non-streaming JSON).
import { errorDetail, headers, httpMessage, NETWORK_HINT, normalizeBase, type ChatMessage, type Settings } from './api'
import type { Hit } from './retrieval'

export type JudgeResult = {
  grounded: boolean
  noHalluc: boolean
  cited: boolean
  refusal: boolean
  score: number
  comment: string
}

/** What the judge saw: question, chunks in retrieval order, answer. */
export type JudgeInput = {
  question: string
  chunks: { id: string; section: string; text: string; method: string; score: number }[]
  answer: string
}

export type JudgeOutcome = { result: JudgeResult; notes: string[] }

export class JudgeError extends Error {
  notes: string[]
  constructor(message: string, notes: string[] = []) {
    super(message)
    this.notes = notes
  }
}

export function makeJudgeInput(question: string, hits: Hit[], answer: string): JudgeInput {
  return {
    question,
    chunks: hits.map((h) => ({
      id: h.chunk.id,
      section: h.chunk.section,
      text: h.chunk.text,
      method: h.method,
      score: Number(h.score.toFixed(4)),
    })),
    answer,
  }
}

const JUDGE_PROMPT = `당신은 RAG 챗봇 답변의 평가자입니다. 아래 [질문], [근거자료], [답변]을 읽고 다음 기준으로 JSON만 출력합니다.
grounded: 답변 내용이 근거자료에서 나왔는가 (true 또는 false)
noHalluc: 근거에 없는 사실을 지어내지 않았는가 (true 또는 false)
cited: 답변에 [ID] 표시가 있는가 (true 또는 false)
refusal: 근거자료에 답이 없어 답을 찾을 수 없다고 응답했으면 true, 그 외에는 false
score: grounded, noHalluc, cited를 반영한 0~100 사이 정수
comment: 짧은 한국어 평어

출력 예시:
{"grounded":true,"noHalluc":true,"cited":true,"refusal":false,"score":90,"comment":"자료에 있는 근거로 답했고 ID를 표시했습니다."}`

export function buildJudgeMessages(input: JudgeInput): ChatMessage[] {
  const content = [
    JUDGE_PROMPT,
    '',
    '[질문]',
    input.question,
    '',
    '[근거자료]',
    ...input.chunks.map((c) => `[${c.id} | ${c.section}] ${c.text}`),
    '',
    '[답변]',
    input.answer,
  ].join('\n')
  return [{ role: 'user', content }]
}

/** Strict check of the judge's JSON. Throws with the first problem found. */
export function validateJudge(value: unknown): JudgeResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('JSON 객체가 아닙니다')
  const o = value as Record<string, unknown>
  for (const k of ['grounded', 'noHalluc', 'cited', 'refusal'] as const) {
    if (typeof o[k] !== 'boolean') throw new Error(`${k}가 불리언이 아닙니다`)
  }
  const score = o.score
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) {
    throw new Error('score가 0~100 정수가 아닙니다')
  }
  if (typeof o.comment !== 'string') throw new Error('comment가 문자열이 아닙니다')
  return {
    grounded: o.grounded as boolean,
    noHalluc: o.noHalluc as boolean,
    cited: o.cited as boolean,
    refusal: o.refusal as boolean,
    score,
    comment: o.comment,
  }
}

type Body = {
  model: string
  messages: ChatMessage[]
  stream: false
  temperature?: number
  response_format?: { type: 'json_object' }
  chat_template_kwargs?: { enable_thinking: false }
}

const ONLY_JSON = '\n\nJSON 객체 하나로만 답하세요.'
const REMOVAL_ORDER = ['response_format', 'temperature', 'chat_template_kwargs'] as const
const MAX_ATTEMPTS = 6

/** Which option a 400 error complains about (named in the message), else the next removable one. */
function rejectedOption(message: string, body: Body): (typeof REMOVAL_ORDER)[number] | null {
  const named = REMOVAL_ORDER.find((k) => k in body && message.toLowerCase().includes(k))
  return named ?? REMOVAL_ORDER.find((k) => k in body) ?? null
}

export async function runJudge(
  settings: Settings,
  input: JudgeInput,
  signal?: AbortSignal,
  timeoutMs = 120000,
): Promise<JudgeOutcome> {
  const notes: string[] = []
  const body: Body = {
    model: settings.model.trim(),
    messages: buildJudgeMessages(input),
    stream: false,
    response_format: { type: 'json_object' },
    temperature: 0,
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const ctrl = new AbortController()
    let timedOut = false
    const onAbort = () => ctrl.abort()
    signal?.addEventListener('abort', onAbort)
    const timer = setTimeout(() => {
      timedOut = true
      ctrl.abort()
    }, timeoutMs)

    let res: Response
    try {
      res = await fetch(`${normalizeBase(settings.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: headers(settings, true),
        body: JSON.stringify(body),
        signal: ctrl.signal,
      })
    } catch (e) {
      if (timedOut) throw new JudgeError('응답 없음: 판정 요청이 시간 안에 끝나지 않았습니다.', notes)
      if (signal?.aborted) throw new JudgeError('판정이 취소되었습니다.', notes)
      throw new JudgeError(e instanceof TypeError ? NETWORK_HINT : String(e), notes)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    if (res.status === 400) {
      const message = errorDetail(await res.json().catch(() => null))
      const key = rejectedOption(message, body)
      if (!key) throw new JudgeError(`${httpMessage(400)} ${message}`.trim(), notes)
      delete body[key]
      notes.push(`400 → ${key} 제거 후 재시도`)
      if (key === 'response_format') {
        body.messages = [{ role: 'user', content: body.messages[0].content + ONLY_JSON }]
        notes.push('"JSON 객체 하나로만 답하세요." 추가')
      }
      continue
    }
    if (!res.ok) {
      const d = errorDetail(await res.json().catch(() => null))
      throw new JudgeError(httpMessage(res.status) + (d ? ` (${d})` : ''), notes)
    }

    let data: { choices?: { finish_reason?: string; message?: { content?: unknown } }[] }
    try {
      data = await res.json()
    } catch {
      throw new JudgeError('판정 응답이 JSON이 아닙니다.', notes)
    }
    const choice = data.choices?.[0]
    const content = choice?.message?.content
    const empty = typeof content !== 'string' || !content.trim()

    if (choice?.finish_reason !== 'stop' || empty) {
      // Qwen3.5 may spend its whole budget thinking and return nothing: retry once with thinking off.
      if (!body.chat_template_kwargs) {
        body.chat_template_kwargs = { enable_thinking: false }
        notes.push(`판정이 비었거나 중단됨(finish_reason=${choice?.finish_reason ?? '없음'}) → enable_thinking:false로 재시도`)
        continue
      }
      throw new JudgeError(
        empty ? '판정 내용이 비어 있습니다.' : `판정이 완료되지 않았습니다(finish_reason=${choice?.finish_reason}).`,
        notes,
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(content as string)
    } catch {
      // some servers wrap JSON in a ```json fence even when asked not to
      const fenced = (content as string).trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
      try {
        if (!fenced) throw new Error('no fence')
        parsed = JSON.parse(fenced[1])
        notes.push('코드 블록으로 감싼 JSON을 풀어 읽음')
      } catch {
        throw new JudgeError('판정 내용을 JSON으로 읽지 못했습니다.', notes)
      }
    }
    try {
      return { result: validateJudge(parsed), notes }
    } catch (e) {
      throw new JudgeError(`판정 형식 오류: ${e instanceof Error ? e.message : String(e)}`, notes)
    }
  }
  throw new JudgeError('재시도 횟수를 넘었습니다.', notes)
}
