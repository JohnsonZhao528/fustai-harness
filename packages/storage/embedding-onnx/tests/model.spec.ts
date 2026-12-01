/** Inference runs against the pinned local weights through a stubbed transformers pipeline. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { loadEmbedder } from '../src/model.ts'
import type { AssetFile, ModelLock } from '../src/runtime.ts'

const { env, pipeline } = vi.hoisted(() => ({
  env: { allowRemoteModels: true, allowLocalModels: true, localModelPath: '' },
  pipeline: vi.fn(),
}))
vi.mock('@huggingface/transformers', () => ({ env, pipeline }))

const lock: ModelLock = {
  id: 'fake', repo: 'Xenova/fake-model', revision: 'rev1', license: 'MIT', dimensions: 2,
  files: [{ path: 'onnx/model_quantized.onnx', bytes: 4, sha256: 'a' } satisfies AssetFile],
}

let root: string
const config = (over: Record<string, unknown> = {}): Config => Config(Object.assign({ dataRoot: root }, over))
const vectorizer = (vectors: number[][]) => vi.fn(async (texts: readonly string[]) => ({
  tolist: () => texts.map((_text, index) => vectors[index % vectors.length] as number[]),
}))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-embed-model-'))
  pipeline.mockReset()
  env.allowRemoteModels = true
  env.allowLocalModels = true
  env.localModelPath = ''
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('loads local weights only, selecting the pinned precision', async () => {
  pipeline.mockResolvedValue(vectorizer([[0, 1]]))
  const quantized = await loadEmbedder(config(), lock)
  expect(env).toEqual({ allowRemoteModels: false, allowLocalModels: true, localModelPath: join(root, 'models') })
  expect(pipeline).toHaveBeenCalledWith('feature-extraction', 'Xenova/fake-model', { dtype: 'q8' })
  expect(quantized.dimensions).toBe(2)

  pipeline.mockResolvedValue(vectorizer([[0, 1]]))
  await loadEmbedder(config({ quantized: false }), lock)
  expect(pipeline).toHaveBeenLastCalledWith('feature-extraction', 'Xenova/fake-model', { dtype: 'fp32' })
})

it('embeds a batch in order with cls pooling and normalization', async () => {
  const fake = vectorizer([[1, 2], [3, 4]])
  pipeline.mockResolvedValue(fake)
  const embedder = await loadEmbedder(config(), lock)
  expect(await embedder.embed(['甲', '乙'], new AbortController().signal)).toEqual([[1, 2], [3, 4]])
  expect(fake).toHaveBeenCalledWith(['甲', '乙'], { pooling: 'cls', normalize: true })
})

it('stops a request that is already cancelled and one cancelled while running', async () => {
  pipeline.mockResolvedValue(vectorizer([[1, 2]]))
  const embedder = await loadEmbedder(config(), lock)
  const early = new AbortController()
  early.abort(new Error('cancel before start'))
  await expect(embedder.embed(['甲'], early.signal)).rejects.toThrow('cancel before start')

  let settle: ((value: { tolist: () => number[][] }) => void) | undefined
  pipeline.mockResolvedValue(vi.fn(() => new Promise((resolve) => { settle = resolve })))
  const running = await loadEmbedder(config(), lock)
  const late = new AbortController()
  const pending = running.embed(['甲'], late.signal)
  late.abort(new Error('cancel mid-flight'))
  await expect(pending).rejects.toThrow('cancel mid-flight')
  settle?.({ tolist: () => [[1, 2]] })
})

it('names an abort reason that is not an error object', async () => {
  pipeline.mockResolvedValue(vi.fn(() => new Promise<never>(() => {})))
  const embedder = await loadEmbedder(config(), lock)
  const controller = new AbortController()
  controller.abort('no reason object')
  await expect(embedder.embed(['甲'], controller.signal)).rejects.toThrow(/Embedding request aborted/)
})

it('rethrows an inference failure that is an error object', async () => {
  pipeline.mockResolvedValue(vi.fn(async () => { throw new Error('runtime exploded') }))
  const embedder = await loadEmbedder(config(), lock)
  await expect(embedder.embed(['甲'], new AbortController().signal)).rejects.toThrow('runtime exploded')
})

it('names an inference failure that is not an error object', async () => {
  const failure: unknown = 'no error object'
  pipeline.mockResolvedValue(vi.fn(async () => { throw failure }))
  const embedder = await loadEmbedder(config(), lock)
  await expect(embedder.embed(['甲'], new AbortController().signal)).rejects.toThrow(/Embedding inference failed/)
})
