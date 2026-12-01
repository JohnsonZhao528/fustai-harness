/** Structured failure for embedding asset downloads, carrying a machine-readable reason. */

/** Categorized cause of a failed embedding asset download. */
export type EmbeddingDownloadReason = 'http' | 'integrity' | 'timeout' | 'network' | 'storage' | 'unsupported' | 'unknown'

/** Machine-readable details about a download failure. */
export interface EmbeddingDownloadInfo {
  /** Locked file path that failed. */
  file: string
  /** Origin the attempt was made against, when known. */
  source: string
  /** Categorized failure cause. */
  reason: EmbeddingDownloadReason
  /** HTTP status for an `http` failure. */
  status?: number | undefined
}

const NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EPIPE', 'EPROTO'])
const STORAGE_CODES = new Set(['ENOENT', 'EACCES', 'EROFS', 'ENOSPC', 'EMFILE', 'ENFILE'])

/**
 * Classify a thrown error into a download reason.
 * @param error - the caught error, possibly a Node filesystem or network error.
 * @returns `network` for transport failures, `storage` for filesystem failures, otherwise `unknown`.
 */
export function classifyDownloadFailure(error: unknown): EmbeddingDownloadReason {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code !== undefined && NETWORK_CODES.has(code)) return 'network'
  if (code !== undefined && STORAGE_CODES.has(code)) return 'storage'
  return 'unknown'
}

/** A download failure that surfaces a localized, actionable reason to the host. */
export class EmbeddingDownloadError extends Error {
  /** Categorized details about the failure. */
  readonly download: EmbeddingDownloadInfo

  /**
   * @param info - categorized download failure details.
   * @param options - optional error cause to preserve.
   */
  constructor(info: EmbeddingDownloadInfo, options?: { cause?: unknown }) {
    super(`Embedding download failed (${info.reason}) for ${info.file}` +
      (info.status === undefined ? '' : ` with HTTP ${info.status}`) +
      (info.source === '' ? '' : ` from ${info.source}`), options)
    this.name = 'EmbeddingDownloadError'
    this.download = info
  }
}
