// Hybrid retrieval over public/moducon-docs.json: vector top-10 + up to 5 extra BM25 candidates.
// Pure functions only (no DOM, no TS-only runtime syntax) so Node scripts can import this file too.

export type Doc = {
  id: string
  text: string
  url: string
  section: string
  vector: number[]
}

export type Method = 'vector' | 'bm25'
export type Hit = { chunk: Doc; score: number; method: Method }
export type SearchResult = {
  hits: Hit[]
  /**
   * true when the best vector score is below WEAK_EVIDENCE_THRESHOLD, unless a distinctive query token
   * appears in a chunk (lexicalMatches non-empty) and the vector score is at least LEXICAL_RESCUE_FLOOR.
   */
  weak: boolean
  topVectorScore: number
  /** distinctive query tokens (present in at most half of the chunks) found in at least one chunk */
  lexicalMatches: string[]
}

export const VECTOR_TOP_K = 10
export const BM25_EXTRA_MAX = 5
export const WEAK_EVIDENCE_THRESHOLD = 0.55
/** A query token found in more than this share of chunks (e.g. "deleuze") is not evidence. */
export const COMMON_TOKEN_SHARE = 0.5
/** Lexical evidence only rescues a low vector score if the vector score is at least this high. */
export const LEXICAL_RESCUE_FLOOR = 0.45

const K1 = 1.2
const B = 0.75

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
    'me more my no not of on or our she should so such than that the their them then there these they this those to up ' +
    'was we were what when where which who whom why will with would you your about after all also any been being both ' +
    'each few other over same some too very just only own out off once here again further while during before'
  ).split(' '),
)

/** Lowercase, split on non letters/digits, drop one-character tokens and stopwords. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
}

/** Documents are read from BASE_URL in the browser; pass a url explicitly elsewhere. */
export function defaultDocsUrl(): string {
  return `${import.meta.env.BASE_URL}moducon-docs.json`
}

export async function loadDocs(url: string = defaultDocsUrl()): Promise<Doc[]> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`)
  return (await res.json()) as Doc[]
}

export function vectorSearch(queryVector: number[], docs: Doc[], k = VECTOR_TOP_K): Hit[] {
  return docs
    .map((chunk) => ({ chunk, score: cosine(queryVector, chunk.vector), method: 'vector' as const }))
    .sort((x, y) => y.score - x.score)
    .slice(0, k)
}

/**
 * BM25 over chunk text only. A query token counts as present in a chunk token when the chunk token
 * contains it (partial match), so "virtual" also matches "virtuality".
 * Returns a score per doc index (0 = no match).
 */
export function bm25Scores(query: string, docs: Doc[]): number[] {
  const qTokens = [...new Set(tokenize(query))]
  const docTokens = docs.map((d) => tokenize(d.text))
  const avgLen = docTokens.reduce((s, t) => s + t.length, 0) / (docs.length || 1) || 1
  const N = docs.length

  // term frequency = number of chunk tokens that contain the query token
  const tf = qTokens.map((q) => docTokens.map((tokens) => tokens.reduce((n, t) => n + (t.includes(q) ? 1 : 0), 0)))
  const idf = tf.map((row) => {
    const df = row.filter((n) => n > 0).length
    return Math.log(1 + (N - df + 0.5) / (df + 0.5))
  })

  return docs.map((_, i) => {
    const len = docTokens[i].length
    let score = 0
    for (let q = 0; q < qTokens.length; q++) {
      const f = tf[q][i]
      if (f === 0) continue
      score += idf[q] * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * len) / avgLen)))
    }
    return score
  })
}

/**
 * Query tokens that partially match at least one chunk but are not common across the corpus.
 * Used as lexical evidence: an exact rare term (Sokal, phonemes) counts even if its vector score is low.
 */
export function lexicalMatches(query: string, docs: Doc[]): string[] {
  const docTokens = docs.map((d) => tokenize(d.text))
  return [...new Set(tokenize(query))].filter((q) => {
    const df = docTokens.filter((tokens) => tokens.some((t) => t.includes(q))).length
    return df > 0 && df / docs.length <= COMMON_TOKEN_SHARE
  })
}

export function hybridSearch(query: string, queryVector: number[], docs: Doc[]): SearchResult {
  const vectorHits = vectorSearch(queryVector, docs)
  const taken = new Set(vectorHits.map((h) => h.chunk.id))
  const scores = bm25Scores(query, docs)

  const extra = docs
    .map((chunk, i) => ({ chunk, raw: scores[i] }))
    .filter((c) => c.raw > 0 && !taken.has(c.chunk.id))
    .sort((x, y) => y.raw - x.raw)
    .slice(0, BM25_EXTRA_MAX)
  const best = extra[0]?.raw ?? 1
  const bm25Hits: Hit[] = extra.map((c) => ({ chunk: c.chunk, score: c.raw / best, method: 'bm25' }))

  const topVectorScore = vectorHits[0]?.score ?? 0
  const matches = lexicalMatches(query, docs)
  return {
    hits: [...vectorHits, ...bm25Hits],
    weak:
      topVectorScore < WEAK_EVIDENCE_THRESHOLD &&
      !(matches.length > 0 && topVectorScore >= LEXICAL_RESCUE_FLOOR),
    topVectorScore,
    lexicalMatches: matches,
  }
}
