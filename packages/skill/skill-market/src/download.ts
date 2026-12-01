/**
 * Bounded HTTP reads used by the market. Both index documents and packages are
 * read with a hard byte ceiling and a timeout so a hostile or broken source
 * cannot exhaust memory.
 * @module @deepseek-ai/dsh-skill-market/src/download
 */

/** Timeout and size bounds for one download. */
export interface DownloadLimits {
  /** Abort the request after this many milliseconds. */
  readonly timeoutMs: number
  /** Reject the response once it exceeds this many bytes. */
  readonly maxBytes: number
}

/** A download that failed, timed out, or exceeded its byte ceiling. */
export class DownloadError extends Error {
  /**
   * @param message - Why the download failed.
   */
  constructor(message: string) {
    super(message)
    this.name = 'DownloadError'
  }
}

/**
 * Download one resource into memory.
 * @param url - Absolute HTTP(S) URL.
 * @param limits - Timeout and byte ceiling.
 * @returns The response body.
 * @throws DownloadError on transport failure, a non-2xx status, or an oversized body.
 */
export async function downloadBytes(url: string, limits: DownloadLimits): Promise<Buffer> {
  let response: Response
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(limits.timeoutMs),
      headers: { accept: '*/*' },
    })
  } catch (error) {
    throw new DownloadError(`request to ${url} failed: ${describe(error)}`)
  }
  if (!response.ok) throw new DownloadError(`request to ${url} returned HTTP ${response.status}`)
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > limits.maxBytes) {
    throw new DownloadError(`response from ${url} declares ${declared} bytes, above the ${limits.maxBytes} byte limit`)
  }
  if (!response.body) throw new DownloadError(`response from ${url} has no body`)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limits.maxBytes) {
      await reader.cancel()
      throw new DownloadError(`response from ${url} exceeded the ${limits.maxBytes} byte limit`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}

/**
 * Download and parse one JSON document.
 * @param url - Absolute HTTP(S) URL.
 * @param limits - Timeout and byte ceiling.
 * @returns The parsed JSON value.
 * @throws DownloadError when the body is not valid JSON.
 */
export async function downloadJson(url: string, limits: DownloadLimits): Promise<unknown> {
  const bytes = await downloadBytes(url, limits)
  try {
    const decoded: unknown = JSON.parse(bytes.toString('utf8'))
    return decoded
  } catch {
    throw new DownloadError(`response from ${url} is not valid JSON`)
  }
}

/**
 * @param error - Thrown value from `fetch`.
 * @returns A short, display-safe message.
 */
function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
