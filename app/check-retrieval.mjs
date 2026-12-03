// Prints chunk IDs + cosine similarity for sample questions (top 10, plus rank 11 if present),
// or with --compare <phrase> compares public/question-vector.json (browser) to the Node vector.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { embedQuery, cosine } from './embedder.mjs'
import { hybridSearch, vectorSearch, WEAK_EVIDENCE_THRESHOLD } from './src/retrieval.ts'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const DOCS = path.join(ROOT, 'public', 'moducon-docs.json')
const QVEC = path.join(ROOT, 'public', 'question-vector.json')

const DEFAULT_QUESTIONS = [
  'What did Deleuze inherit from Bergson, and where did he break away from him?',
  'What does Deleuze mean by the virtual?',
  'What should I prepare when golden rain falls from the sky?',
]

const HYBRID_QUESTIONS = [
  ...DEFAULT_QUESTIONS,
  'What is univocity of being according to Deleuze?',
  'Who won the 2022 FIFA World Cup?',
]

const hybrid = process.argv.includes('--hybrid')
const args = process.argv.slice(2).filter((a) => a !== '--hybrid')
const ci = args.indexOf('--compare')

if (ci !== -1) {
  const phrase = args[ci + 1]
  if (!phrase) { console.error('usage: node check-retrieval.mjs --compare "<phrase>"'); process.exit(1) }
  const raw = JSON.parse(await fs.readFile(QVEC, 'utf8'))
  const browser = Array.isArray(raw) ? raw : (raw.vector ?? raw.embedding)
  if (!Array.isArray(browser)) throw new Error('question-vector.json: expected an array or {vector:[...]}')
  if (raw.text && raw.text !== phrase) console.warn(`warning: question-vector.json text is "${raw.text}", comparing against "${phrase}"`)
  const node = await embedQuery(phrase)
  console.log(`phrase          : ${phrase}`)
  console.log(`browser dims    : ${browser.length}, node dims: ${node.length}`)
  console.log(`cosine(browser, node) = ${cosine(browser, node).toFixed(6)}`)
} else if (hybrid) {
  const docs = JSON.parse(await fs.readFile(DOCS, 'utf8'))
  const questions = args.length ? args : HYBRID_QUESTIONS
  for (const q of questions) {
    const qv = await embedQuery(q)
    const vec = vectorSearch(qv, docs)
    const res = hybridSearch(q, qv, docs)
    const added = res.hits.filter((h) => h.method === 'bm25')
    console.log(`
Q: ${q}`)
    console.log(`   weak evidence: ${res.weak ? 'YES' : 'no'} (top vector ${res.topVectorScore.toFixed(4)}, threshold ${WEAK_EVIDENCE_THRESHOLD}; lexical: ${res.lexicalMatches.join(',') || '-'})`)
    console.log(`   vector only  : ${vec.map((h) => h.chunk.id.replace('DL-', '')).join(' ')}`)
    console.log(`   hybrid       : ${res.hits.map((h) => `${h.chunk.id.replace('DL-', '')}${h.method === 'bm25' ? '*' : ''}`).join(' ')}   (* = bm25 addition)`)
    console.log(`   bm25 added   : ${added.length ? added.map((h) => `${h.chunk.id}=${h.score.toFixed(2)}`).join(' ') : '(none)'}`)
  }
} else {
  const docs = JSON.parse(await fs.readFile(DOCS, 'utf8'))
  const questions = args.length ? args : DEFAULT_QUESTIONS
  for (const q of questions) {
    const qv = await embedQuery(q)
    const ranked = docs.map((d) => ({ id: d.id, section: d.section, score: cosine(qv, d.vector) })).sort((a, b) => b.score - a.score)
    console.log(`\nQ: ${q}`)
    ranked.slice(0, 11).forEach((r, i) => {
      const extra = i === 10 ? '  (rank 11)' : ''
      console.log(`${String(i + 1).padStart(2)}. ${r.id}  ${r.score.toFixed(4)}  ${r.section}${extra}`)
    })
  }
}
