/** Deployment configuration for the local ONNX embedding provider. */
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/** Local runtime, download, and inference settings. */
export interface Config {
  /** Absolute directory under which verified model files are cached. */
  dataRoot: string
  /** Hugging Face-compatible origins compared before downloading each missing asset; the first listed is preferred. */
  modelOrigins: string[]
  /** Explicit Hugging Face-compatible origin; bypasses mirror comparison and public fallback. */
  modelOrigin?: string | undefined
  /** Deadline for concurrent HEAD probes that choose a download source. */
  modelProbeTimeoutMs: number
  /** Serve the release-pinned quantized weights; `false` requests full-precision weights, which this release does not pin. */
  quantized: boolean
  /** Deadline for one embedding call after the model is loaded. */
  requestTimeoutMs: number
  /** Deadline for preparing (downloading and verifying) model files during background warm-up. */
  prepareTimeoutMs: number
  /** Maximum number of texts accepted in one embedding request. */
  maxBatchSize: number
  /** Maximum UTF-16 length of one input text. */
  maxInputChars: number
}

/** Validate deployment-varying choices at plugin activation. */
export const Config: z<Partial<Config>, Config> = z.object({
  dataRoot: z.string().min(1).required(),
  modelOrigins: z.array(z.string().pattern(/^https?:\/\/[^/\s?#@]+\/?$/)).min(1)
    .default(['https://hf-mirror.com', 'https://huggingface.co']),
  modelOrigin: z.union([z.string().pattern(/^https?:\/\/[^/\s?#@]+\/?$/), z.const(undefined)]),
  modelProbeTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3000),
  quantized: z.boolean().default(true),
  requestTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60_000),
  prepareTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(600_000),
  maxBatchSize: z.natural().min(1).default(32),
  maxInputChars: z.natural().min(1).default(2000),
})
