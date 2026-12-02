/**
 * Text embedding Service Definition behind `ctx.embedding`. Declares the model
 * identity, batch request/result contract, and readiness states; performs no
 * inference, downloads, or model loading. Providers (e.g.
 * `@deepseek-ai/dsh-embedding-onnx`) supply the service; consumers depend only
 * on this package.
 * @module @deepseek-ai/dsh-embedding
 */

import type {} from '@deepseek-ai/cordis'
import type {
  EmbeddingAvailability,
  EmbeddingModel,
  EmbeddingRequest,
  EmbeddingResult,
  EmbeddingVector,
} from './types.ts'

export type {
  EmbeddingAvailability,
  EmbeddingModel,
  EmbeddingRequest,
  EmbeddingResult,
  EmbeddingVector,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Text embedding provider for semantic retrieval. */
    embedding: EmbeddingService
  }
}

/** A supplied text embedding provider. */
export interface EmbeddingService {
  /** Model identity the provider serves; present once the provider is constructed. */
  readonly model: EmbeddingModel
  /**
   * Maximum UTF-16 length of one text this provider accepts; `embed` rejects a
   * longer input. A consumer embedding stored documents cuts its text to this
   * length so one long document cannot fail the call for its whole batch.
   */
  readonly maxInputChars: number
  /**
   * Read current readiness without downloading, loading, or running inference.
   * @returns the provider's present availability state.
   */
  status(): EmbeddingAvailability
  /**
   * Embed a batch of texts. Vectors follow the request order and length.
   * @param request - texts to embed and optional cancellation signal.
   * @returns model name, shared dimensionality, and one vector per text.
   */
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>
}

/**
 * Cosine similarity of two equal-length vectors.
 * @param a - first vector.
 * @param b - second vector, same length as `a`.
 * @returns similarity in `[-1, 1]`; `0` when either vector has zero magnitude.
 * @throws when the vectors differ in length.
 */
export function cosineSimilarity(a: EmbeddingVector, b: EmbeddingVector): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding vectors differ in length: ${a.length} vs ${b.length}`)
  }
  let dot = 0
  let normA = 0
  let normB = 0
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] as number
    const y = b[index] as number
    dot += x * y
    normA += x * x
    normB += y * y
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
