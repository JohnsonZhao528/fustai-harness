/**
 * Semantic ranking inputs for the knowledge base: the text an entry is embedded
 * from, the hash that decides whether a stored vector is still usable, and the
 * comparisons that turn vectors into ranks and duplicate suggestions. No model
 * call happens here; the service supplies vectors and rows.
 * @module @deepseek-ai/dsh-knowledge-base/src/embedding
 */

import { cosineSimilarity, type EmbeddingModel, type EmbeddingVector } from '@deepseek-ai/dsh-embedding'
import { createHash } from 'node:crypto'
import { encodeScope, parseScope } from './scope.ts'
import type { StoredKnowledgeBaseEmbedding, StoredKnowledgeBaseEntry } from './storage.ts'
import type {
  KnowledgeBaseDuplicateEntry,
  KnowledgeBaseDuplicateGroup,
  KnowledgeBaseEntry,
} from './types.ts'

/**
 * Text one entry is embedded from: its title and body, cut to the provider's
 * accepted input length. Tags and aliases stay keyword-only signals, so the
 * vector is never the only route to a literal hit and a keyword hit never
 * depends on the model.
 * @param entry - Title and body to combine.
 * @param maxChars - Longest text the mounted provider accepts, from
 * `EmbeddingService.maxInputChars`.
 * @returns The embedding input for that entry.
 */
export function embeddingInput(
  entry: Pick<KnowledgeBaseEntry, 'title' | 'content'>,
  maxChars: number,
): string {
  const text = `${entry.title}\n${entry.content}`
  if (text.length <= maxChars) return text
  // Cutting between a surrogate pair would leave one unpaired code unit.
  const last = text.charCodeAt(maxChars - 1)
  const half = last >= 0xd800 && last <= 0xdbff ? 1 : 0
  return text.slice(0, maxChars - half)
}

/**
 * SHA-256 of one embedding input, in lowercase hex. A stored row keeps this
 * digest so re-running a pass over an unchanged entry costs no inference.
 * @param text - Embedding input from {@link embeddingInput}.
 * @returns The hex digest.
 */
export function embeddingContentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Whether a stored row must be recomputed: the entry's text changed, or the row
 * came from another model, revision, or dimensionality. A provider that swaps its
 * weights under a retained name and revision changes the space its vectors live
 * in, so `dimensions` is compared too; the license follows the model identity and
 * needs no separate comparison.
 * @param row - Stored row for one entry.
 * @param model - Model identity the provider serves now.
 * @param contentHash - Digest of the entry's embedding input now.
 * @returns True when the row cannot serve the current text and model.
 */
export function embeddingIsStale(
  row: StoredKnowledgeBaseEmbedding,
  model: EmbeddingModel,
  contentHash: string,
): boolean {
  return row.contentHash !== contentHash
    || row.model !== model.name
    || row.revision !== model.revision
    || row.dimensions !== model.dimensions
}

/**
 * Row to store for one embedded entry. The vector is copied so a caller's array
 * cannot later change what the index holds, and the model identity plus digest
 * recorded here is what a later pass compares against.
 * @param target - Entry, its embedding input, and that input's digest.
 * @param model - Model identity that produced the vector.
 * @param vector - Dense vector for `target.text`.
 * @param embeddedAt - Epoch milliseconds of the call that produced it.
 * @returns The row to write under the entry id.
 */
export function embeddingRow(
  target: { readonly id: string; readonly contentHash: string },
  model: EmbeddingModel,
  vector: EmbeddingVector,
  embeddedAt: number,
): StoredKnowledgeBaseEmbedding {
  return {
    entryId: target.id,
    model: model.name,
    revision: model.revision,
    license: model.license,
    dimensions: model.dimensions,
    vector: [...vector],
    contentHash: target.contentHash,
    embeddedAt,
  }
}

/** Entry paired with the row that describes it, ready for comparison. */
interface VectorizedEntry {
  readonly id: string
  readonly title: string
  readonly scope: KnowledgeBaseEntry['scope']
  /** Encoded scope, compared as one string instead of a branded object. */
  readonly scopeKey: string
  /** Model identity recorded on the row, which may predate the provider's. */
  readonly model: string
  readonly revision: string
  readonly vector: EmbeddingVector
}

/**
 * Cosine of one query against every entry whose row still matches `model`.
 * Entries with no row, or with a row an older model wrote, stay absent from the
 * map so keyword evidence alone ranks them; a missing row is a valid state, not
 * a zero similarity that could outrank another entry. A row whose vector has
 * another length is skipped too, because `cosineSimilarity` throws instead of
 * scoring incomparable vectors.
 * @param query - Vector of the search query, produced by `model`.
 * @param entries - Entries the caller may read.
 * @param rows - Stored rows keyed by entry id.
 * @param model - Model identity the query vector came from.
 * @param maxChars - Longest text the provider accepts, used to rebuild each entry's embedding input.
 * @returns Cosine per entry id, with negative similarities clamped to zero.
 */
export function querySimilarities(
  query: EmbeddingVector,
  entries: readonly StoredKnowledgeBaseEntry[],
  rows: ReadonlyMap<string, StoredKnowledgeBaseEmbedding>,
  model: EmbeddingModel,
  maxChars: number,
): Map<string, number> {
  const similarities = new Map<string, number>()
  for (const entry of entries) {
    const row = rows.get(entry.id)
    if (row === undefined) continue
    if (embeddingIsStale(row, model, embeddingContentHash(embeddingInput(entry, maxChars)))) continue
    if (row.vector.length !== query.length) continue
    const similarity = cosineSimilarity(query, row.vector)
    similarities.set(entry.id, similarity > 0 ? similarity : 0)
  }
  return similarities
}

/**
 * Near-duplicate suggestions: every pair of readable entries in one scope whose
 * rows share a model identity and reach `threshold` cosine. Rows only, never a
 * model call, so the read answers from what the index already holds. Vectors
 * from different models are incomparable, a pair whose vectors differ in length
 * is skipped rather than compared, and pairs across scopes stay apart because
 * each scope has its own reader.
 *
 * A pair is the unit, not a merged cluster: an entry that resembles several
 * others appears in several groups, and nothing is deleted here.
 * @param entries - Entries the caller may read.
 * @param rows - Stored rows keyed by entry id.
 * @param threshold - Minimum cosine that counts as a near-duplicate.
 * @param generatedAt - Epoch milliseconds stamped on every group.
 * @returns Groups ordered by similarity, strongest first.
 */
export function duplicateGroups(
  entries: readonly StoredKnowledgeBaseEntry[],
  rows: ReadonlyMap<string, StoredKnowledgeBaseEmbedding>,
  threshold: number,
  generatedAt: number,
): KnowledgeBaseDuplicateGroup[] {
  const candidates: VectorizedEntry[] = []
  for (const entry of entries) {
    const row = rows.get(entry.id)
    if (row === undefined) continue
    const scope = parseScope(entry.scope)
    candidates.push({
      id: entry.id,
      title: entry.title,
      scope,
      scopeKey: encodeScope(scope),
      model: row.model,
      revision: row.revision,
      vector: row.vector,
    })
  }
  const groups: KnowledgeBaseDuplicateGroup[] = []
  for (const [index, left] of candidates.entries()) {
    for (const right of candidates.slice(index + 1)) {
      if (left.scopeKey !== right.scopeKey) continue
      if (left.model !== right.model || left.revision !== right.revision) continue
      if (left.vector.length !== right.vector.length) continue
      const similarity = cosineSimilarity(left.vector, right.vector)
      if (similarity < threshold) continue
      groups.push({
        entries: [duplicateEntry(left), duplicateEntry(right)],
        similarity,
        generatedAt,
      })
    }
  }
  return groups.toSorted((left, right) => right.similarity - left.similarity)
}

/**
 * Project one candidate onto the reference the page displays.
 * @param candidate - Vectorized entry to project.
 * @returns The duplicate entry reference.
 */
function duplicateEntry(candidate: VectorizedEntry): KnowledgeBaseDuplicateEntry {
  return { id: candidate.id, title: candidate.title, scope: candidate.scope }
}
