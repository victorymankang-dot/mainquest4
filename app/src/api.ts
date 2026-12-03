// OpenAI-compatible API helpers: GET /models check and streaming POST /chat/completions.

export type Settings = { baseUrl: string; apiKey: string; model: string }

export const normalizeBase = (u: string) => u.trim().replace(/\/+$/, '')

export function headers(s: Settings, json = false): HeadersInit {
  const h: Record<string, string> = { Authorization: `Bearer ${s.apiKey.trim()}` }
  if (json) h['Content-Type'] = 'application/json'
  if (/ngrok/i.test(s.baseUrl)) h['ngrok-skip-browser-warning'] = '1'
  return h
}

export const NETWORK_HINT =
  '서버에 연결하지 못했습니다. 주소(/v1까지)와 서버 실행 여부를 확인하세요. 브라우저에서 호출하므로 서버가 CORS를 허용해야 하고 ' +
  '(Access-Control-Allow-Origin, 그리고 Authorization·Content-Type·ngrok-skip-browser-warning 헤더 허용), ' +
  'ngrok 터널이 켜져 있어야 합니다.'

export function httpMessage(status: number): string {
  if (status === 401) return '인증 실패(401): API 키가 없거나 올바르지 않습니다. 키를 확인하세요.'
  if (status === 404)
    return '찾을 수 없음(404): 주소(/v1까지, Google은 …/v1beta/openai)와 모델명이 서버에 있는 이름인지 확인하세요. 모델명이 틀려도 404가 납니다.'
  if (status === 429) return '요청 한도 초과(429): 잠시 뒤에 다시 시도하세요.'
  if (status >= 500) return `서버 오류(${status}): 서버 쪽 문제입니다. 잠시 뒤에 다시 시도하세요.`
  return `요청 실패(HTTP ${status}).`
}

/** Message text from an OpenAI-style error body: {error:{message}}, {error:"…"}, or Google's [{error:{message}}]. */
export function errorDetail(body: unknown): string {
  const first = Array.isArray(body) ? body[0] : body
  const err = (first as { error?: unknown } | null | undefined)?.error
  if (typeof err === 'string') return err
  const msg = (err as { message?: unknown } | null | undefined)?.message
  if (typeof msg === 'string') return msg
  const top = (first as { message?: unknown; detail?: unknown } | null | undefined)
  if (typeof top?.message === 'string') return top.message
  if (typeof top?.detail === 'string') return top.detail
  return ''
}

export type ConnectionResult =
  | { ok: true; models: string[]; modelMatch: boolean }
  | { ok: false; message: string }

export async function checkConnection(s: Settings, timeoutMs = 15000): Promise<ConnectionResult> {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  try {
    const res = await fetch(`${normalizeBase(s.baseUrl)}/models`, { headers: headers(s), signal: ctrl.signal })
    if (!res.ok) {
      const d = errorDetail(await res.json().catch(() => null))
      return { ok: false, message: httpMessage(res.status) + (d ? ` (${d})` : '') }
    }
    const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null
    const models = (body?.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string')
    // Google's OpenAI-compatible list returns ids like "models/gemini-2.5-flash"; accept either spelling.
    const wanted = s.model.trim().replace(/^models\//, '')
    return { ok: true, models, modelMatch: models.some((id) => id.replace(/^models\//, '') === wanted) }
  } catch (e) {
    if (timedOut) return { ok: false, message: '응답 없음: 서버가 시간 안에 응답하지 않았습니다.' }
    if (e instanceof TypeError) return { ok: false, message: NETWORK_HINT }
    return { ok: false, message: String(e) }
  } finally {
    clearTimeout(timer)
  }
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type ChatOutcome =
  | { kind: 'done' }
  | { kind: 'stopped' } // user pressed stop
  | { kind: 'timeout' } // no bytes for idleTimeoutMs
  | { kind: 'interrupted' } // stream ended/dropped without [DONE] and without a stop
  | { kind: 'http'; status: number; message: string }
  | { kind: 'network'; message: string } // could not reach the server (CORS, ngrok, DNS)
  | { kind: 'server-error'; message: string } // an `error` frame inside the event stream

export async function streamChat(o: {
  settings: Settings
  messages: ChatMessage[]
  signal: AbortSignal
  onDelta: (text: string) => void
  idleTimeoutMs?: number
}): Promise<ChatOutcome> {
  const ctrl = new AbortController()
  let userStopped = false
  let timedOut = false
  let gotBytes = false
  const onAbort = () => {
    userStopped = true
    ctrl.abort()
  }
  if (o.signal.aborted) return { kind: 'stopped' }
  o.signal.addEventListener('abort', onAbort)
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      ctrl.abort()
    }, o.idleTimeoutMs ?? 60000)
  }

  try {
    arm()
    const res = await fetch(`${normalizeBase(o.settings.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: headers(o.settings, true),
      body: JSON.stringify({ model: o.settings.model.trim(), messages: o.messages, stream: true }),
      signal: ctrl.signal,
    })
    if (!res.ok) {
      const detail = errorDetail(await res.json().catch(() => null))
      return { kind: 'http', status: res.status, message: httpMessage(res.status) + (detail ? ` (${detail})` : '') }
    }
    if (!res.body) return { kind: 'interrupted' }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finished = false
    let serverError: string | null = null

    const handleEvent = (raw: string) => {
      const data = raw
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n')
      if (!data) return
      if (data.trim() === '[DONE]') {
        finished = true
        return
      }
      let obj: { error?: unknown; choices?: { delta?: { content?: unknown } }[] }
      try {
        obj = JSON.parse(data)
      } catch {
        return // ignore non-JSON frames
      }
      if (obj.error) {
        const err = obj.error as { message?: unknown }
        serverError =
          typeof obj.error === 'string'
            ? obj.error
            : typeof err.message === 'string'
              ? err.message
              : JSON.stringify(obj.error)
        return
      }
      const content = obj.choices?.[0]?.delta?.content
      if (typeof content === 'string') o.onDelta(content)
    }

    while (!finished && serverError === null) {
      const { done, value } = await reader.read()
      if (done) break
      gotBytes = true
      arm()
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''
      for (const ev of events) {
        handleEvent(ev)
        if (finished || serverError !== null) break
      }
    }
    if (!finished && serverError === null && buffer.trim()) handleEvent(buffer)
    if (serverError !== null) {
      void reader.cancel().catch(() => {})
      return { kind: 'server-error', message: serverError }
    }
    if (finished) {
      void reader.cancel().catch(() => {})
      return { kind: 'done' }
    }
    return { kind: 'interrupted' }
  } catch (e) {
    if (userStopped) return { kind: 'stopped' }
    if (timedOut) return { kind: 'timeout' }
    if (gotBytes) return { kind: 'interrupted' }
    if (e instanceof TypeError) return { kind: 'network', message: NETWORK_HINT }
    return { kind: 'network', message: String(e) }
  } finally {
    clearTimeout(timer)
    o.signal.removeEventListener('abort', onAbort)
  }
}
