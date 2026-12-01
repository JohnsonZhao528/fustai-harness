/** Data types for text embeddings; the Service Definition carries no inference or downloads. */

/** Identity of one embedding model, pinned so a stored vector can be reconciled with its producer. */
export interface EmbeddingModel {
  /** Model name as published by its source, e.g. `Xenova/bge-small-zh-v1.5`. */
  name: string
  /** Source revision the weights and tokenizer were taken from. */
  revision: string
  /** Dimensionality of every vector this model produces. */
  dimensions: number
  /** SPDX identifier of the model license. */
  license: string
  /** Whether the served weights are quantized rather than full precision. */
  quantized: boolean
}

/** One dense embedding vector. */
export type EmbeddingVector = readonly number[]

/** Batch embedding request. */
export interface EmbeddingRequest {
  /** Texts to embed; the result vectors follow this order and length. */
  texts: readonly string[]
  /** Cancellation for the whole batch. */
  signal?: AbortSignal | undefined
}

/** Batch embedding result. */
export interface EmbeddingResult {
  /** Model name that produced the vectors. */
  model: string
  /** Dimensionality shared by every vector; equals `EmbeddingModel.dimensions`. */
  dimensions: number
  /** One vector per requested text, in the same order as `EmbeddingRequest.texts`. */
  vectors: readonly EmbeddingVector[]
}

/** Readiness of the embedding provider; discriminated on `state`. */
export type EmbeddingAvailability =
  | { state: 'ready'; model: EmbeddingModel }
  | { state: 'absent' }
  | { state: 'pending'; step: string }
  | { state: 'failed'; reason: string }
