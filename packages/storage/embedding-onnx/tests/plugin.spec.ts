/** The provider prepares weights in the background at activation, degrades without crashing, and shares one preparation. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import * as Provider from '../src/index.ts'
import { EmbeddingDownloadError } from '../src/download-error.ts'
import type { Embedder } from '../src/model.ts'

vi.mock('../src/runtime.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime.ts')>()
  return { ...actual, prepareRuntime: vi.fn() }
})
vi.mock('../src/model.ts', () => ({ loadEmbedder: vi.fn() }))

const runtime = await import('../src/runtime.ts')
const model = await import('../src/model.ts')

/** One embedding batch per text, so a loaded model is observable without real weights. */
const fakeEmbedder: Embedder = {
  dimensions: 512,
  embed: async (texts: readonly string[]) => texts.map((_text, index) => [index, index + 1, index + 2, index + 3]),
}

/** Stage handles that let a test settle the preparation activation already started. */
interface Stages {
  download: { finish(): void; fail(reason: unknown): void }
  load: { finish(): void; fail(reason: unknown): void }
}

let root: string
const teardown: Array<() => Promise<void>> = []

/** Mount the provider and capture its warnings; preparation begins but does not settle. */
async function mount(options: Partial<Config> = {}) {
  const ctx = new Context()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const stages: Stages = {
    download: { finish: () => {}, fail: () => {} },
    load: { finish: () => {}, fail: () => {} },
  }
  vi.mocked(runtime.prepareRuntime).mockImplementation((_config, _lock, signal) => new Promise<void>((resolve, reject) => {
    const abort = () =>{  reject(new Error(String(signal.reason))) }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    stages.download.finish = resolve
    stages.download.fail = reject
  }))
  vi.mocked(model.loadEmbedder).mockImplementation(() => new Promise<Embedder>((resolve, reject) => {
    stages.load.finish = () =>{  resolve(fakeEmbedder) }
    stages.load.fail = reject
  }))
  await ctx.plugin(Provider, Config({ dataRoot: root, ...options }))
  teardown.push(() => ctx.fiber.dispose())
  return { embedding: ctx.embedding, warn, ...stages }
}

/** Let queued microtasks and abort listeners run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-embed-plugin-'))
  vi.mocked(runtime.prepareRuntime).mockClear()
  vi.mocked(model.loadEmbedder).mockClear()
})
afterEach(async () => {
  while (teardown.length > 0) await teardown.shift()!()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

it('exposes the pinned model identity and starts preparation at activation', async () => {
  const { embedding } = await mount()
  expect(embedding.model).toEqual({
    name: 'Xenova/bge-small-zh-v1.5', revision: '75c43b069aac4d136ba6bc1122f995fedcfd2781',
    dimensions: 512, license: 'MIT', quantized: true,
  })
  expect(runtime.prepareRuntime).toHaveBeenCalledTimes(1)
  expect(model.loadEmbedder).not.toHaveBeenCalled()
  expect(embedding.status()).toEqual({ state: 'pending', step: 'downloading' })
})

it('reaches ready through downloading and loading without any embedding request', async () => {
  const { embedding, download, load } = await mount()
  download.finish()
  await settle()
  expect(embedding.status()).toEqual({ state: 'pending', step: 'loading' })
  load.finish()
  await settle()
  expect(embedding.status()).toEqual({ state: 'ready', model: embedding.model })
  expect(model.loadEmbedder).toHaveBeenCalledTimes(1)
})

it('embeds through the warmed model without preparing again', async () => {
  const { embedding, download, load } = await mount()
  download.finish()
  await settle()
  load.finish()
  await settle()
  expect(await embedding.embed({ texts: ['甲', '乙'] })).toEqual({
    model: 'Xenova/bge-small-zh-v1.5', dimensions: 512, vectors: [[0, 1, 2, 3], [1, 2, 3, 4]],
  })
  expect(runtime.prepareRuntime).toHaveBeenCalledTimes(1)
  expect(model.loadEmbedder).toHaveBeenCalledTimes(1)
})

it('joins the in-flight preparation instead of starting a second one', async () => {
  const { embedding, download, load } = await mount()
  const first = embedding.embed({ texts: ['甲'] })
  const second = embedding.embed({ texts: ['乙'] })
  expect(runtime.prepareRuntime).toHaveBeenCalledTimes(1)
  download.finish()
  await settle()
  load.finish()
  expect(await Promise.all([first, second])).toEqual([
    { model: 'Xenova/bge-small-zh-v1.5', dimensions: 512, vectors: [[0, 1, 2, 3]] },
    { model: 'Xenova/bge-small-zh-v1.5', dimensions: 512, vectors: [[0, 1, 2, 3]] },
  ])
  expect(model.loadEmbedder).toHaveBeenCalledTimes(1)
})

it('reports a download failure once and keeps the mounted provider usable', async () => {
  const { embedding, download, warn } = await mount()
  download.fail(new EmbeddingDownloadError({ file: 'onnx/model_quantized.onnx', source: 'https://hf-mirror.com', reason: 'network' }))
  await settle()
  expect(embedding.status()).toEqual({ state: 'failed', reason: 'network' })
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]?.[0]).toMatch(/background preparation failed/)
})

it('prepares again when a consumer needs vectors after a failed warm-up', async () => {
  const { embedding, download, load } = await mount()
  download.fail(new EmbeddingDownloadError({ file: 'tokenizer.json', source: 'https://hf-mirror.com', reason: 'network' }))
  await settle()
  const pending = embedding.embed({ texts: ['甲'] })
  expect(runtime.prepareRuntime).toHaveBeenCalledTimes(2)
  download.finish()
  await settle()
  load.finish()
  expect(await pending).toEqual({ model: 'Xenova/bge-small-zh-v1.5', dimensions: 512, vectors: [[0, 1, 2, 3]] })
  expect(embedding.status()).toEqual({ state: 'ready', model: embedding.model })
})

it('reports an unknown failure when loading verified weights fails', async () => {
  const { embedding, download, load } = await mount()
  download.finish()
  await settle()
  load.fail(new Error('weights unreadable'))
  await settle()
  expect(embedding.status()).toEqual({ state: 'failed', reason: 'unknown' })
})

it('stays silent when teardown cancels preparation', async () => {
  const { warn } = await mount()
  await teardown.shift()!()
  await settle()
  expect(warn).not.toHaveBeenCalled()
})

it('returns an empty result without waiting for preparation', async () => {
  const { embedding } = await mount()
  expect(await embedding.embed({ texts: [] })).toEqual({ model: 'Xenova/bge-small-zh-v1.5', dimensions: 512, vectors: [] })
  expect(model.loadEmbedder).not.toHaveBeenCalled()
})

it('rejects oversized batches and over-long inputs before embedding', async () => {
  const { embedding } = await mount({ maxBatchSize: 1 })
  await expect(embedding.embed({ texts: ['a', 'b'] })).rejects.toThrow(/maxBatchSize/)
  await expect(embedding.embed({ texts: ['x'.repeat(2001)] })).rejects.toThrow(/maxInputChars/)
  expect(model.loadEmbedder).not.toHaveBeenCalled()
})

it('skips preparation and refuses to embed on an unsupported platform', async () => {
  vi.stubGlobal('process', { ...process, platform: 'darwin', arch: 'x64' })
  const { embedding } = await mount()
  expect(runtime.prepareRuntime).not.toHaveBeenCalled()
  expect(embedding.status()).toMatchObject({ state: 'failed', reason: /darwin-x64/ })
  await expect(embedding.embed({ texts: ['甲'] })).rejects.toThrow(/unavailable/)
})

it('skips preparation and reports failure when full-precision weights are requested', async () => {
  const { embedding } = await mount({ quantized: false })
  expect(runtime.prepareRuntime).not.toHaveBeenCalled()
  expect(embedding.status()).toMatchObject({ state: 'failed', reason: /FP32/ })
  await expect(embedding.embed({ texts: ['甲'] })).rejects.toThrow(/FP32/)
})

it('unregisters the service when the owning fiber is disposed', async () => {
  const ctx = new Context()
  await ctx.plugin(Provider, Config({ dataRoot: root }))
  expect(ctx.get('embedding')).toBeDefined()
  await ctx.fiber.dispose()
  expect(ctx.get('embedding')).toBeUndefined()
})

it('fails loud at activation for a relative dataRoot and validates mirror defaults', () => {
  expect(() => { Provider.apply(new Context(), Config({ dataRoot: 'relative/path' })) }).toThrow(/absolute/)
  const c = Config({ dataRoot: root })
  expect(c.modelOrigins).toEqual(['https://hf-mirror.com', 'https://huggingface.co'])
  expect(c.quantized).toBe(true)
  expect(() => Config({ dataRoot: root, modelOrigin: 'not-a-url' })).toThrow()
})

it('activates with a single explicit mirror origin', async () => {
  const { embedding } = await mount({ modelOrigin: 'https://single.example' })
  expect(embedding.model.dimensions).toBe(512)
})
