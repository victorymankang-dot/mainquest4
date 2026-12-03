// Shared embedding pipeline for Node scripts.
// Mirrors the browser path: same tokenizer.json, same model_no_gather_q4.onnx(+_data),
// mean-pool last_hidden_state with attention_mask (padding excluded), then L2-normalize.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-node'
import { AutoTokenizer, env } from '@huggingface/transformers'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
export const MODELS_DIR = path.join(ROOT, 'models')
export const MODEL_NAME = 'embeddinggemma-300m'
export const MODEL_PATH = path.join(MODELS_DIR, MODEL_NAME, 'onnx', 'model_no_gather_q4.onnx')
export const DIM = 768
export const MAX_LENGTH = 512
export const QUERY_PREFIX = 'task: search result | query: '
export const DOC_PREFIX = 'title: none | text: '

env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = MODELS_DIR

let tokenizerP, sessionP
export function loadTokenizer() {
  return (tokenizerP ??= AutoTokenizer.from_pretrained(MODEL_NAME))
}
export function loadSession() {
  // external data file (model_no_gather_q4.onnx_data) is resolved next to the .onnx file
  return (sessionP ??= ort.InferenceSession.create(MODEL_PATH, { executionProviders: ['cpu'] }))
}

function l2normalize(v) {
  let s = 0
  for (const x of v) s += x * x
  const n = Math.sqrt(s) || 1
  return v.map((x) => x / n)
}

/** Embed one already-prefixed string -> normalized number[768]. */
export async function embedOne(text) {
  const [tok, session] = await Promise.all([loadTokenizer(), loadSession()])
  const enc = await tok(text, { padding: true, truncation: true, max_length: MAX_LENGTH })
  const ids = enc.input_ids
  const mask = enc.attention_mask
  const [b, t] = ids.dims
  const feeds = {
    input_ids: new ort.Tensor('int64', ids.data, [b, t]),
    attention_mask: new ort.Tensor('int64', mask.data, [b, t]),
  }
  const out = await session.run(feeds)
  const hs = out.last_hidden_state
  const [, , h] = hs.dims
  const pooled = new Float64Array(h)
  let count = 0
  for (let i = 0; i < t; i++) {
    if (Number(mask.data[i]) === 0) continue // skip padding
    count++
    for (let j = 0; j < h; j++) pooled[j] += hs.data[i * h + j]
  }
  for (let j = 0; j < h; j++) pooled[j] /= Math.max(count, 1)
  return l2normalize(Array.from(pooled))
}

export const embedQuery = (q) => embedOne(QUERY_PREFIX + q)
export const embedDocument = (d) => embedOne(DOC_PREFIX + d)

export function cosine(a, b) {
  let d = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return d / (Math.sqrt(na) * Math.sqrt(nb) || 1)
}
