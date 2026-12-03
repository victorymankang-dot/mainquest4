import { useEffect, useRef, useState } from 'react'
import { checkConnection, streamChat, type ChatOutcome, type Settings } from './api'
import { embedQuery, isModelCached, loadEmbedder, type EmbedProgress } from './embedding'
import { makeJudgeInput, runJudge, type JudgeInput, type JudgeResult } from './judge'
import { buildMessages } from './prompt'
import { hybridSearch, loadDocs, WEAK_EVIDENCE_THRESHOLD, type Doc, type Hit, type SearchResult } from './retrieval'

type Conn =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ok'; models: string[]; modelMatch: boolean }
  | { state: 'error'; message: string }

type StageState = 'idle' | 'active' | 'done' | 'error' | 'stopped'
type Notice = { tone: 'info' | 'warn' | 'error'; text: string }

type Judge =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; result: JudgeResult; input: JudgeInput; notes: string[] }
  | { state: 'error'; judgeError: string; input: JudgeInput; notes: string[] }

const DEFAULT_MODEL = 'gemini-3.5-flash-lite'
const DEFAULT_QUESTION = 'What did Deleuze inherit from Bergson, and where did he break away from him?'

function load(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable */
  }
}

const mb = (n: number) => (n / 1024 / 1024).toFixed(1)

function describeOutcome(o: ChatOutcome): Notice | null {
  switch (o.kind) {
    case 'done':
      return null
    case 'stopped':
      return { tone: 'info', text: '생성을 중지했습니다. 지금까지의 답변과 출처는 그대로 남겨 두었습니다.' }
    case 'timeout':
      return { tone: 'error', text: '응답 없음: 서버에서 일정 시간 데이터가 오지 않아 연결을 끊었습니다.' }
    case 'interrupted':
      return { tone: 'error', text: '응답이 중단됨: 완료 신호([DONE]) 없이 스트림이 끊겼습니다. 답변이 끝까지 오지 않았을 수 있습니다.' }
    case 'http':
      return { tone: 'error', text: o.message }
    case 'network':
      return { tone: 'error', text: o.message }
    case 'server-error':
      return null // shown in its own box
  }
}

export default function App() {
  const [settings, setSettings] = useState<Settings>({
    baseUrl: load('rag.baseUrl'),
    apiKey: '',
    model: load('rag.model') || DEFAULT_MODEL,
  })
  const [conn, setConn] = useState<Conn>({ state: 'idle' })
  const [question, setQuestion] = useState(DEFAULT_QUESTION)

  const [cached, setCached] = useState<boolean | null>(null)
  const [embed, setEmbed] = useState<EmbedProgress | null>(null)
  const [stages, setStages] = useState<Record<'embedding' | 'search' | 'generation', StageState>>({
    embedding: 'idle',
    search: 'idle',
    generation: 'idle',
  })
  const [stageNote, setStageNote] = useState({ embedding: '', search: '', generation: '' })

  const [result, setResult] = useState<SearchResult | null>(null)
  const [answer, setAnswer] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [generating, setGenerating] = useState(false)

  const [judge, setJudge] = useState<Judge>({ state: 'idle' })
  const [copied, setCopied] = useState('')

  const docsRef = useRef<Promise<Doc[]> | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const judgeAbortRef = useRef<AbortController | null>(null)
  const answerRef = useRef('')

  useEffect(() => {
    void isModelCached().then(setCached)
  }, [])

  const setStage = (k: keyof typeof stages, s: StageState, note = '') => {
    setStages((p) => ({ ...p, [k]: s }))
    setStageNote((p) => ({ ...p, [k]: note }))
  }

  const update = (patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }))
    setConn({ state: 'idle' })
  }

  async function connect() {
    save('rag.baseUrl', settings.baseUrl)
    save('rag.model', settings.model)
    setConn({ state: 'checking' })
    const r = await checkConnection(settings)
    setConn(r.ok ? { state: 'ok', models: r.models, modelMatch: r.modelMatch } : { state: 'error', message: r.message })
  }

  const fieldsFilled = Boolean(settings.baseUrl.trim() && settings.apiKey.trim() && settings.model.trim())

  async function ask() {
    const q = question.trim()
    if (!q || running) return
    save('rag.baseUrl', settings.baseUrl)
    save('rag.model', settings.model)
    judgeAbortRef.current?.abort()
    setJudge({ state: 'idle' })
    setRunning(true)
    setAnswer('')
    answerRef.current = ''
    setResult(null)
    setNotice(null)
    setServerError(null)
    setStages({ embedding: 'active', search: 'idle', generation: 'idle' })
    setStageNote({ embedding: '모델 준비 중', search: '', generation: '' })

    let res: SearchResult
    try {
      await loadEmbedder((p) => {
        setEmbed(p)
        if (p.phase === 'tokenizer') setStageNote((n) => ({ ...n, embedding: '토크나이저 로드 중' }))
        if (p.phase === 'download')
          setStageNote((n) => ({
            ...n,
            embedding: `${p.cached ? '캐시에서 읽는 중' : '다운로드 중'} · ${p.file} ${mb(p.loaded)}/${mb(p.total)} MB`,
          }))
        if (p.phase === 'session') setStageNote((n) => ({ ...n, embedding: '모델 초기화 중' }))
      })
      setCached(true)
      setStageNote((n) => ({ ...n, embedding: '질문 벡터 계산 중' }))
      const vector = await embedQuery(q)

      // Exposed for check-retrieval.mjs --compare: copy JSON.stringify(window.questionVector)
      // into public/question-vector.json.
      window.questionVector = vector
      console.log(window.questionVector)
      console.log(JSON.stringify(window.questionVector))
      setStage('embedding', 'done', `${vector.length}차원 · ${embed?.cached || cached ? '캐시 사용' : '새로 다운로드'}`)

      setStage('search', 'active', '문서 읽는 중')
      docsRef.current ??= loadDocs()
      const docs = await docsRef.current
      res = hybridSearch(q, vector, docs)
      setResult(res)
      const added = res.hits.filter((h) => h.method === 'bm25').length
      setStage('search', 'done', `벡터 ${res.hits.length - added}개 + BM25 ${added}개 · 1위 ${res.topVectorScore.toFixed(3)}`)
    } catch (e) {
      docsRef.current = null
      setStages((p) => ({ ...p, [p.search === 'active' ? 'search' : 'embedding']: 'error' }))
      setNotice({ tone: 'error', text: `임베딩/검색 실패: ${e instanceof Error ? e.message : String(e)}` })
      setRunning(false)
      return
    }

    const ctrl = new AbortController()
    abortRef.current = ctrl
    setGenerating(true)
    setStage('generation', 'active', '답변 생성 중')
    const outcome = await streamChat({
      settings,
      messages: buildMessages(q, res.hits, res.topVectorScore),
      signal: ctrl.signal,
      onDelta: (t) => {
        answerRef.current += t
        setAnswer(answerRef.current)
      },
    })
    abortRef.current = null
    setGenerating(false)
    setNotice(describeOutcome(outcome))
    if (outcome.kind === 'server-error') setServerError(outcome.message)
    setStage(
      'generation',
      outcome.kind === 'done' ? 'done' : outcome.kind === 'stopped' ? 'stopped' : 'error',
      outcome.kind === 'done' ? '완료' : outcome.kind === 'stopped' ? '중지됨' : '오류',
    )
    setRunning(false)

    // Judge only a finished answer; a failure never touches the answer or sources already shown.
    if (outcome.kind === 'done' && answerRef.current.trim()) {
      const input = makeJudgeInput(q, res.hits, answerRef.current)
      const jc = new AbortController()
      judgeAbortRef.current = jc
      setJudge({ state: 'running' })
      try {
        const { result: r, notes } = await runJudge(settings, input, jc.signal)
        setJudge({ state: 'done', result: r, input, notes })
      } catch (e) {
        if (jc.signal.aborted) return
        const err = e as { message?: string; notes?: string[] }
        setJudge({ state: 'error', judgeError: err.message ?? String(e), input, notes: err.notes ?? [] })
      }
    }
  }

  const stop = () => abortRef.current?.abort()

  async function copyJson(label: string, value: unknown) {
    const text = JSON.stringify(value, null, 2)
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(label)
    setTimeout(() => setCopied(''), 1500)
  }

  const lowEvidence = result && result.topVectorScore < WEAK_EVIDENCE_THRESHOLD
  const embedPct = embed && embed.phase === 'download' && embed.total ? Math.round((embed.loaded / embed.total) * 100) : null

  return (
    <main className="app">
      <h1>Deleuze RAG Chatbot</h1>

      <section className="card">
        <h2>소개</h2>
        <ul>
          <li>
            <b>대상 사용자:</b> 질 들뢰즈의 철학을 영어로 학습하려는 입문자·연구자
          </li>
          <li>
            <b>자료 범위:</b> 스탠퍼드 철학 백과사전(SEP) <em>Gilles Deleuze</em> 항목과 보조 공개 논문 1건(Bill Ross, 2024)
          </li>
          <li>
            <b>범위 밖 질문:</b> 자료에 답이 없으면 없다고 안내합니다. 근거 유사도가 낮으면(벡터 1위 {WEAK_EVIDENCE_THRESHOLD} 미만)
            경고가 표시됩니다.
          </li>
        </ul>
      </section>

      <section className="card">
        <h2>API 연결</h2>
        <div className="grid">
          <label>
            주소 (/v1까지)
            <input
              value={settings.baseUrl}
              onChange={(e) => update({ baseUrl: e.target.value })}
              placeholder="https://example.ngrok-free.app/v1"
              autoComplete="off"
            />
          </label>
          <label>
            API 키
            <input
              type="password"
              value={settings.apiKey}
              onChange={(e) => update({ apiKey: e.target.value })}
              placeholder="키는 저장하지 않습니다"
              autoComplete="off"
            />
          </label>
          <label>
            모델명
            <input
              value={settings.model}
              onChange={(e) => update({ model: e.target.value })}
              placeholder="model-id"
              autoComplete="off"
              list="model-options"
            />
            <datalist id="model-options">
              {conn.state === 'ok' && conn.models.map((m) => <option key={m} value={m.replace(/^models\//, '')} />)}
            </datalist>
          </label>
        </div>
        <div className="row">
          <button onClick={connect} disabled={!fieldsFilled || conn.state === 'checking'}>
            {conn.state === 'error' ? '재시도' : '연결 확인'}
          </button>
          <span className={`badge ${conn.state === 'ok' ? 'ok' : conn.state === 'error' ? 'bad' : ''}`}>
            연결: {conn.state === 'ok' ? '성공' : conn.state === 'error' ? '실패' : conn.state === 'checking' ? '확인 중…' : '미확인'}
          </span>
          <span className={`badge ${conn.state === 'ok' ? (conn.modelMatch ? 'ok' : 'bad') : ''}`}>
            모델명: {conn.state === 'ok' ? (conn.modelMatch ? '일치' : '불일치') : '미확인'}
          </span>
        </div>
        {conn.state === 'error' && <p className="msg error">{conn.message}</p>}
        {conn.state === 'ok' && !conn.modelMatch && (
          <p className="msg warn">
            입력한 모델명이 서버 목록에 없습니다. 사용 가능: {conn.models.length ? conn.models.join(', ') : '(목록 비어 있음)'}
          </p>
        )}
      </section>

      <section className="card">
        <h2>질문</h2>
        <textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={3} placeholder="Ask in English" />
        <div className="row">
          <button onClick={ask} disabled={!fieldsFilled || running || !question.trim()}>
            질문하기
          </button>
          <button className="secondary" onClick={stop} disabled={!generating}>
            중지
          </button>
          {!fieldsFilled && <span className="hint">주소·키·모델명을 모두 입력하세요.</span>}
        </div>

        <ol className="stages">
          {(
            [
              ['embedding', '1. 임베딩'],
              ['search', '2. 검색'],
              ['generation', '3. 생성'],
            ] as const
          ).map(([k, label]) => (
            <li key={k} className={`stage ${stages[k]}`}>
              <b>{label}</b> <span>{stageNote[k] || { idle: '대기', active: '진행 중', done: '완료', error: '오류', stopped: '중지됨' }[stages[k]]}</span>
            </li>
          ))}
        </ol>

        <p className="hint">
          임베딩 모델: {cached === null ? '확인 중' : cached ? '브라우저 캐시에 있음' : '캐시에 없음 (첫 질문에서 약 195 MB 다운로드)'}
        </p>
        {embedPct !== null && embed?.phase === 'download' && (
          <div className="bar" title={`${embedPct}%`}>
            <div style={{ width: `${embedPct}%` }} />
          </div>
        )}
      </section>

      {(answer || result || notice || serverError) && (
        <section className="card">
          <h2>답변</h2>
          {lowEvidence && (
            <p className="msg warn">
              근거 부족: 벡터 1위 점수 {result.topVectorScore.toFixed(3)} (기준 {WEAK_EVIDENCE_THRESHOLD} 미만)
              {result.lexicalMatches.length > 0 && ` · 어휘 일치: ${result.lexicalMatches.join(', ')}`}. 자료 밖 질문일 수 있습니다.
            </p>
          )}
          {answer && <div className="answer">{answer}</div>}
          {serverError && (
            <p className="msg error">
              <b>서버 오류 프레임:</b> {serverError}
            </p>
          )}
          {notice && <p className={`msg ${notice.tone}`}>{notice.text}</p>}

          {judge.state === 'running' && <p className="hint">자동 판정 중…</p>}
          {judge.state === 'error' && (
            <div className="judge">
              <p className="msg error">
                <b>judgeError:</b> {judge.judgeError}
              </p>
              {judge.notes.length > 0 && <p className="hint">재시도 기록: {judge.notes.join(' → ')}</p>}
              <button className="secondary small" onClick={() => copyJson('input', judge.input)}>
                {copied === 'input' ? '복사됨' : '판정 입력 JSON 복사'}
              </button>
            </div>
          )}
          {judge.state === 'done' && (
            <div className="judge">
              <div className="row">
                <span className={`badge ${judge.result.grounded ? 'ok' : 'bad'}`}>근거 {judge.result.grounded ? '✓' : '✗'}</span>
                <span className={`badge ${judge.result.noHalluc ? 'ok' : 'bad'}`}>환각 없음 {judge.result.noHalluc ? '✓' : '✗'}</span>
                <span className={`badge ${judge.result.cited ? 'ok' : 'bad'}`}>인용 {judge.result.cited ? '✓' : '✗'}</span>
                <span className="badge">거절 {judge.result.refusal ? '예' : '아니오'}</span>
                <span className={`badge score ${judge.result.score >= 70 ? 'ok' : judge.result.score >= 40 ? '' : 'bad'}`}>
                  점수 {judge.result.score}
                </span>
              </div>
              <p className="comment">{judge.result.comment}</p>
              <details>
                <summary>배지 상세</summary>
                {judge.notes.length > 0 && <p className="hint">재시도 기록: {judge.notes.join(' → ')}</p>}
                <div className="row">
                  <button className="secondary small" onClick={() => copyJson('result', judge.result)}>
                    {copied === 'result' ? '복사됨' : '판정 결과 JSON 복사'}
                  </button>
                  <button className="secondary small" onClick={() => copyJson('input', judge.input)}>
                    {copied === 'input' ? '복사됨' : '판정 입력 JSON 복사'}
                  </button>
                </div>
                <pre>{JSON.stringify(judge.result, null, 2)}</pre>
              </details>
            </div>
          )}

          {result && (
            <>
              <h3>출처</h3>
              <ul className="chips">
                {result.hits.map((h: Hit) => (
                  <li key={h.chunk.id}>
                    <a href={h.chunk.url} target="_blank" rel="noreferrer" className={`chip ${h.method}`}>
                      <b>[{h.chunk.id}]</b> {h.chunk.section}
                      <span className="meta">
                        {h.method} · {h.score.toFixed(3)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </main>
  )
}
