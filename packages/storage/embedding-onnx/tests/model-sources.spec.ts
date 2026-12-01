/** Mirror ordering prefers the first responsive source and keeps fallbacks for downloads. */
import { afterEach, expect, it, vi } from 'vitest'
import { orderModelSources } from '../src/model-sources.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const head = (status: number): Response => new Response(null, { status })

it('returns a single candidate without probing', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const urls = await orderModelSources(['https://only.example/a'], 1000, new AbortController().signal)
  expect(urls).toEqual(['https://only.example/a'])
  expect(fetcher).not.toHaveBeenCalled()
})

it('puts the first responsive origin first', async () => {
  const fetcher = vi.fn(async (url: string) => head(url.includes('mirror') ? 404 : 200))
  vi.stubGlobal('fetch', fetcher)
  const urls = await orderModelSources(
    ['https://hf.example/x', 'https://mirror.example/x'], 1000, new AbortController().signal)
  expect(urls).toEqual(['https://hf.example/x', 'https://mirror.example/x'])
})

it('deduplicates repeated origins', async () => {
  const fetcher = vi.fn(async () => head(200))
  vi.stubGlobal('fetch', fetcher)
  const urls = await orderModelSources(['https://a.example/x', 'https://a.example/x'], 1000, new AbortController().signal)
  expect(urls).toEqual(['https://a.example/x'])
  expect(fetcher).not.toHaveBeenCalled()
})

it('keeps the configured order when every probe fails', async () => {
  const fetcher = vi.fn(async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) })
  vi.stubGlobal('fetch', fetcher)
  const urls = await orderModelSources(
    ['https://one.example/x', 'https://two.example/x'], 1000, new AbortController().signal)
  expect(urls).toEqual(['https://one.example/x', 'https://two.example/x'])
})

it('aborts before probing when the signal is already aborted', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(orderModelSources(['https://a.example/x', 'https://b.example/x'], 1000, controller.signal))
    .rejects.toThrow()
})
