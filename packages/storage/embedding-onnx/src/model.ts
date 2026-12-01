/** Model loading and inference for the ONNX embedding provider, isolated for testing. */
import { env, pipeline } from '@huggingface/transformers'
import type { Config } from './config.ts'
import { modelRoot, type ModelLock } from './runtime.ts'

/** A loaded embedding model that can encode batches of text. */
export interface Embedder {
  /** Dimensionality shared by every produced vector. */
  readonly dimensions: number
  /**
   * Encode texts into normalized dense vectors.
   * @param texts - batch of input strings.
   * @param signal - cancellation for this inference call.
   * @returns one vector per text, in the same order.
   */
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][]>
}

function rejectAbort(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Embedding request aborted')
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error('Embedding inference failed')
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(rejectAbort(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { reject(rejectAbort(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (reason: unknown) => { signal.removeEventListener('abort', onAbort); reject(asError(reason)) },
    )
  })
}

/**
 * Load the pinned, already-verified model from the local cache.
 * Performs no downloads; the caller must run `prepareRuntime` first.
 * @param config - cache root and selected precision.
 * @param lock - pinned model identity.
 * @returns a ready embedder bound to the local ONNX weights.
 */
export async function loadEmbedder(config: Config, lock: ModelLock): Promise<Embedder> {
  env.allowRemoteModels = false
  env.allowLocalModels = true
  env.localModelPath = modelRoot(config)
  const extractor = await pipeline('feature-extraction', lock.repo, { dtype: config.quantized ? 'q8' : 'fp32' })
  return {
    dimensions: lock.dimensions,
    embed: async (texts, signal) => {
      const encoded = await abortable(extractor([...texts], { pooling: 'cls', normalize: true }), signal)
      return encoded.tolist() as number[][]
    },
  }
}
