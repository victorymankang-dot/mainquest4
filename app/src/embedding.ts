// Browser-side query embedding. Same pipeline as the Node scripts (embedder.mjs):
// same tokenizer.json, same model_no_gather_q4.onnx(+_data), mean-pool last_hidden_state with
// attention_mask (padding excluded), L2-normalize, "task: search result | query: " prefix.
import * as ort from 'onnxruntime-web/wasm'
import { AutoTokenizer, env } from '@huggingface/transformers'

export const DIM = 768
const MAX_LENGTH = 512
const QUERY_PREFIX = 'task: search result | query: '
// The model is not shipped with the site (GitHub rejects files over 100 MB): the browser downloads the
// same tokenizer and model_no_gather_q4.onnx(+_data) files from Hugging Face and keeps them in the Cache API.
const MODEL_REPO = 'onnx-community/embeddinggemma-300m-ONNX'
const MODEL_DIR = `https://huggingface.co/${MODEL_REPO}/resolve/main/`
const MODEL_URL = `${MODEL_DIR}onnx/model_no_gather_q4.onnx`
const DATA_FILE = 'model_no_gather_q4.onnx_data'
const DATA_URL = `${MODEL_DIR}onnx/${DATA_FILE}`
const CACHE_NAME = 'moducon-embedding-v2'
// Used when the server does not report a Content-Length for the progress bar.
const EXPECTED_SIZE: Record<string, number> = { [MODEL_URL]: 529476, [DATA_URL]: 194628608 }

export type EmbedProgress = {
  phase: 'tokenizer' | 'download' | 'session' | 'ready'
  file?: string
  loaded: number
  total: number
  /** true when the model files come from the browser cache (no network download) */
  cached: boolean
}

env.allowLocalModels = false
env.allowRemoteModels = true
ort.env.wasm.numThreads = 1 // no cross-origin isolation required

const abs = (u: string) => new URL(u, location.href).href

async function openCache(): Promise<Cache | null> {
  try {
    return 'caches' in self ? await caches.open(CACHE_NAME) : null
  } catch {
    return null
  }
}

export async function isModelCached(): Promise<boolean> {
  const cache = await openCache()
  if (!cache) return false
  const [a, b] = await Promise.all([cache.match(abs(MODEL_URL)), cache.match(abs(DATA_URL))])
  return Boolean(a && b)
}

async function fetchBytes(
  url: string,
  cache: Cache | null,
  onChunk: (loaded: number, total: number, cached: boolean) => void,
): Promise<Uint8Array> {
  const hit = await cache?.match(abs(url))
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer())
    onChunk(buf.length, buf.length, true)
    return buf
  }
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || EXPECTED_SIZE[url] || 0
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    loaded += value.length
    onChunk(loaded, total || loaded, false)
  }
  const bytes = new Uint8Array(loaded)
  let off = 0
  for (const p of parts) {
    bytes.set(p, off)
    off += p.length
  }
  try {
    await cache?.put(abs(url), new Response(bytes))
  } catch {
    /* quota or private mode: continue without caching */
  }
  return bytes
}

type Ready = {
  tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>
  session: ort.InferenceSession
}
let readyPromise: Promise<Ready> | null = null

/** Downloads (or reads from cache) tokenizer + model once, reporting progress. */
export function loadEmbedder(onProgress: (p: EmbedProgress) => void = () => {}): Promise<Ready> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const cached = await isModelCached()
      onProgress({ phase: 'tokenizer', loaded: 0, total: 0, cached })
      const tokenizer = await AutoTokenizer.from_pretrained(MODEL_REPO)
      const cache = await openCache()
      const files: [string, string][] = [
        [MODEL_URL, 'model_no_gather_q4.onnx'],
        [DATA_URL, DATA_FILE],
      ]
      const bytes: Uint8Array[] = []
      for (const [url, file] of files) {
        bytes.push(
          await fetchBytes(url, cache, (loaded, total, fromCache) =>
            onProgress({ phase: 'download', file, loaded, total, cached: fromCache }),
          ),
        )
      }
      onProgress({ phase: 'session', loaded: 0, total: 0, cached })
      const session = await ort.InferenceSession.create(bytes[0], {
        executionProviders: ['wasm'],
        externalData: [{ path: DATA_FILE, data: bytes[1] }],
      })
      onProgress({ phase: 'ready', loaded: 1, total: 1, cached })
      return { tokenizer, session }
    })().catch((e) => {
      readyPromise = null // allow retry
      throw e
    })
  }
  return readyPromise
}

/** Normalized 768-number array for a question (the query prefix is added here). */
export async function embedQuery(question: string): Promise<number[]> {
  const { tokenizer, session } = await loadEmbedder()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const enc: any = await tokenizer(QUERY_PREFIX + question, { padding: true, truncation: true, max_length: MAX_LENGTH })
  const [b, t] = enc.input_ids.dims as [number, number]
  const out = await session.run({
    input_ids: new ort.Tensor('int64', enc.input_ids.data, [b, t]),
    attention_mask: new ort.Tensor('int64', enc.attention_mask.data, [b, t]),
  })
  const hs = out.last_hidden_state
  const h = hs.dims[2]
  const data = hs.data as Float32Array
  const mask = enc.attention_mask.data as BigInt64Array
  const pooled = new Float64Array(h)
  let count = 0
  for (let i = 0; i < t; i++) {
    if (Number(mask[i]) === 0) continue // padding is excluded
    count++
    for (let j = 0; j < h; j++) pooled[j] += data[i * h + j]
  }
  let norm = 0
  for (let j = 0; j < h; j++) {
    pooled[j] /= Math.max(count, 1)
    norm += pooled[j] * pooled[j]
  }
  norm = Math.sqrt(norm) || 1
  const vector = Array.from(pooled, (x) => x / norm)
  if (vector.length !== DIM) throw new Error(`expected ${DIM} dims, got ${vector.length}`)
  return vector
}
