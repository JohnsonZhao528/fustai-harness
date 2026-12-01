/** Source selection for pinned model files across Hugging Face-compatible mirrors. */
import { deadline } from '@deepseek-ai/dsh-timeout'

/**
 * Prefer the first responsive candidate URL while retaining the others for download fallback.
 * All probes settle before returning; if every probe fails, the configured order is preserved.
 * @param candidates - one download URL per configured origin, in preference order.
 * @param timeoutMs - maximum probe duration, including redirects.
 * @param signal - preparation cancellation or deadline.
 * @returns deduplicated URLs with the first responding source first; a single URL needs no probe.
 */
export async function orderModelSources(candidates: readonly string[], timeoutMs: number,
  signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted()
  const urls = [...new Set(candidates)]
  if (urls.length === 1) return urls
  const finished = new AbortController()
  using timeout = deadline(signal, timeoutMs, 'EMBEDDING_SOURCE_PROBE_TIMEOUT')
  const probing = AbortSignal.any([timeout.signal, finished.signal])
  const requests = urls.map(async url => ({ url, response: await fetch(url, { method: 'HEAD', signal: probing }) }))
  let preferred: string | undefined
  try {
    preferred = await Promise.any(requests.map(async (request) => {
      const { url, response } = await request
      if (!response.ok) throw new Error(`Embedding source probe returned HTTP ${response.status}`)
      return url
    }))
  } catch (_unavailableSources) {
    // Downloads can still succeed when an origin refuses HEAD or exceeds the probe deadline.
  } finally {
    finished.abort()
    const settled = await Promise.allSettled(requests)
    await Promise.allSettled(settled.map(async (result) => {
      if (result.status === 'fulfilled') await result.value.response.body?.cancel()
    }))
  }
  signal.throwIfAborted()
  return preferred === undefined ? urls : [preferred, ...urls.filter(url => url !== preferred)]
}
