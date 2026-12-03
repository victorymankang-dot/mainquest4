import type { ChatMessage } from './api'
import type { Hit } from './retrieval'
import { WEAK_EVIDENCE_THRESHOLD } from './retrieval'

/** "2026-12-03 12:34 KST" */
export function kstNow(date = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  )
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} KST`
}

/** One user message: instructions, [Sources], [Question]. The low-similarity note is added only below 0.55. */
export function buildMessages(question: string, hits: Hit[], topVectorScore: number, now = new Date()): ChatMessage[] {
  const lines = [
    'The following excerpts are from public philosophical texts on Gilles Deleuze.',
    'Answer only based on the provided excerpts. If the answer is not in the excerpts, state that you cannot find it in the provided sources.',
  ]
  if (topVectorScore < WEAK_EVIDENCE_THRESHOLD) {
    lines.push('Note: The retrieved excerpts have low similarity. Keep your answer brief.')
  }
  lines.push(
    'Cite the supporting excerpts using [ID] in your answer.',
    `Current time is ${kstNow(now)}. Interpret relative time expressions based on this time.`,
    '',
    '[Sources]',
    ...hits.map((h) => `[${h.chunk.id} | ${h.chunk.section}] ${h.chunk.text}`),
    '',
    '[Question]',
    question,
  )
  return [{ role: 'user', content: lines.join('\n') }]
}
