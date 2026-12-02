/**
 * Local ONNX text embedding provider behind `ctx.embedding`, backed by
 * `@huggingface/transformers` and `onnxruntime-node` on CPU. Activation inspects
 * disk and platform support, then prepares weights in the background, so a
 * mounted provider reaches `ready` without waiting for a consumer to ask for a
 * vector. A missing cache or a failed download never crashes the host.
 * @module @deepseek-ai/dsh-embedding-onnx
 */

import { isAbsolute } from 'node:path'
import { deadline } from '@deepseek-ai/dsh-timeout'
import type { Context, LoggerService } from '@deepseek-ai/cordis'
import type { EmbeddingService } from '@deepseek-ai/dsh-embedding'
import type {
  EmbeddingAvailability,
  EmbeddingModel,
  EmbeddingRequest,
  EmbeddingResult,
} from '@deepseek-ai/dsh-embedding/types'
import { Config } from './config.ts'
import {
  platformSupported,
  prepareRuntime,
  readLock,
  type ModelLock,
} from './runtime.ts'
import { loadEmbedder, type Embedder } from './model.ts'
import { EmbeddingDownloadError } from './download-error.ts'

export { Config } from './config.ts'
export const name = 'embedding-onnx'
export const inject: string[] = []

const UNSUPPORTED = (reason: string): Error => new Error(`Embedding is unavailable: ${reason}`)

/** ONNX-backed embedding service with verified preparation and background warm-up. */
class OnnxEmbeddingService implements EmbeddingService {
  readonly model: EmbeddingModel
  readonly maxInputChars: number
  private embedder: Embedder | undefined
  private preparing: Promise<Embedder> | undefined
  private step = 'loading'
  private failure: string | undefined

  /**
   * @param config - validated runtime configuration.
   * @param lock - checked-in pinned model description.
   */
  constructor(private readonly config: Config, private readonly lock: ModelLock) {
    this.model = {
      name: lock.repo, revision: lock.revision, dimensions: lock.dimensions,
      license: lock.license, quantized: config.quantized,
    }
    this.maxInputChars = config.maxInputChars
  }

  /**
 * Read current readiness without downloading, loading, or running inference.
 * Activation always starts preparation, so a mounted provider reports either a readiness step or a failure.
 */
  status(): EmbeddingAvailability {
    const blocker = this.blocker()
    if (blocker !== undefined) return { state: 'failed', reason: blocker }
    if (this.embedder !== undefined) return { state: 'ready', model: this.model }
    if (this.failure !== undefined) return { state: 'failed', reason: this.failure }
    return { state: 'pending', step: this.step }
  }

  /** Embed a batch of texts, joining the preparation started at activation when it is still running. */
  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    const blocker = this.blocker()
    if (blocker !== undefined) throw UNSUPPORTED(blocker)
    if (request.texts.length === 0) {
      return { model: this.model.name, dimensions: this.model.dimensions, vectors: [] }
    }
    if (request.texts.length > this.config.maxBatchSize) {
      throw new Error(`Embedding batch of ${request.texts.length} exceeds maxBatchSize ${this.config.maxBatchSize}`)
    }
    for (const text of request.texts) {
      if (text.length > this.config.maxInputChars) {
        throw new Error(`Embedding input of ${text.length} characters exceeds maxInputChars ${this.config.maxInputChars}`)
      }
    }
    const embedder = await this.ensureEmbedder(request.signal)
    using timeout = deadline(request.signal ?? new AbortController().signal, this.config.requestTimeoutMs, 'EMBEDDING_REQUEST_TIMEOUT')
    const vectors = await embedder.embed(request.texts, timeout.signal)
    return { model: this.model.name, dimensions: embedder.dimensions, vectors }
  }

  /**
   * Prepare weights in the background so readiness does not depend on a consumer call.
   * A provider that can never serve is left untouched; a failed preparation is reported once and
   * then only through `status()`, so activation and every later search keep succeeding.
   * @param logger - host logger for the one reported failure.
   * @param signal - cancellation owned by the activation effect.
   */
  warm(logger: LoggerService, signal: AbortSignal): void {
    if (this.blocker() !== undefined) return
    void this.ensureEmbedder(signal).catch((error: unknown) => {
      if (!signal.aborted) logger.warn(`embedding-onnx: background preparation failed: ${String(error)}`)
    })
  }

  /** Reason the provider can never serve, or undefined when it can. */
  private blocker(): string | undefined {
    if (!platformSupported()) return `onnxruntime-node publishes no binary for ${process.platform}-${process.arch}`
    if (!this.config.quantized) return 'FP32 weights are not pinned in this release; set quantized to true'
    return undefined
  }

  private async ensureEmbedder(signal: AbortSignal | undefined): Promise<Embedder> {
    if (this.embedder !== undefined) return this.embedder
    if (this.preparing === undefined) {
      const preparing = this.prepare(signal ?? new AbortController().signal)
        .finally(() => { this.preparing = undefined })
      this.preparing = preparing
    }
    return this.preparing
  }

  private async prepare(signal: AbortSignal): Promise<Embedder> {
    this.step = 'downloading'
    this.failure = undefined
    try {
      using timeout = deadline(signal, this.config.prepareTimeoutMs, 'EMBEDDING_PREPARE_TIMEOUT')
      await prepareRuntime(this.config, this.lock, timeout.signal)
      this.step = 'loading'
      this.embedder = await loadEmbedder(this.config, this.lock)
      return this.embedder
    } catch (error) {
      this.failure = error instanceof EmbeddingDownloadError ? error.download.reason : 'unknown'
      throw error
    }
  }
}

/**
 * Provide `ctx.embedding`, inspect disk and platform support, and start background preparation.
 * Teardown cancels an in-flight download or load; a settled embedder needs no cleanup.
 * @param ctx - Host registry.
 * @param config - validated runtime configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (!isAbsolute(config.dataRoot)) throw new Error(`Embedding dataRoot must be absolute: ${config.dataRoot}`)
  for (const origin of config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]) new URL(origin)
  const service = new OnnxEmbeddingService(config, readLock())
  ctx.effect(() => {
    const dispose = ctx.provide('embedding', service)
    const controller = new AbortController()
    service.warm(ctx.logger, controller.signal)
    return () => {
      controller.abort()
      dispose()
    }
  })
}
