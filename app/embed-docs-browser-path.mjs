// Adds a 768-dim vector to every chunk in public/chunks.json -> public/moducon-docs.json.
// Uses the same tokenizer + model_no_gather_q4.onnx as the browser path (see embedder.mjs).
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { embedDocument, DIM, MODEL_PATH } from './embedder.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(ROOT, 'public', 'chunks.json')
const OUT = path.join(ROOT, 'public', 'moducon-docs.json')

const chunks = JSON.parse(await fs.readFile(SRC, 'utf8'))
console.log(`model : ${path.relative(ROOT, MODEL_PATH)}`)
console.log(`input : ${path.relative(ROOT, SRC)} (${chunks.length} chunks)`)

const t0 = Date.now()
const docs = []
for (const [i, c] of chunks.entries()) {
  const vector = await embedDocument(c.text)
  if (vector.length !== DIM) throw new Error(`${c.id}: expected ${DIM} dims, got ${vector.length}`)
  docs.push({ id: c.id, text: c.text, url: c.url, section: c.section, vector })
  console.log(`[${i + 1}/${chunks.length}] ${c.id} embedded (${vector.length} dims, ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
}

await fs.writeFile(OUT, JSON.stringify(docs))
const kb = ((await fs.stat(OUT)).size / 1024).toFixed(0)
console.log(`saved : ${path.relative(ROOT, OUT)} (${docs.length} docs, ${kb} KB)`)
