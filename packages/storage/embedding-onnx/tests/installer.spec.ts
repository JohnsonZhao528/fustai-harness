/** Pinned asset download, verification, and mirror fallback. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TimeoutReason } from '@deepseek-ai/dsh-timeout'
import { Config } from '../src/config.ts'
import {
  assetPath, assetUrl, cacheComplete, modelDir, modelRoot, platformSupported,
  prepareRuntime, readLock, requiredFiles, verifyRuntime, type AssetFile, type ModelLock,
} from '../src/runtime.ts'

const content = Buffer.from('embedding asset payload')
const sha = createHash('sha256').update(content).digest('hex')
const files: AssetFile[] = [
  { path: 'config.json', bytes: content.length, sha256: sha },
  { path: 'onnx/model.onnx', bytes: content.length, sha256: sha },
]
const lock: ModelLock = { id: 'fake', repo: 'Xenova/fake-model', revision: 'rev1', license: 'MIT', dimensions: 4, files }

let root: string
const config = (over: Record<string, unknown> = {}): Config => Config(Object.assign({ dataRoot: root }, over))
const writeAsset = async (c: Config, file: AssetFile, bytes: Buffer): Promise<void> => {
  const path = assetPath(c, lock, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
}
const responsive = () => vi.fn(async (_url: string, init?: RequestInit) =>
  init?.method === 'HEAD' ? new Response(null, { status: 200 }) : new Response(content))

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-embed-onnx-')) })
afterEach(() => { vi.unstubAllGlobals() })

it('reads the checked-in bge-small-zh-v1.5 lock', () => {
  const pinned = readLock()
  expect(pinned.repo).toBe('Xenova/bge-small-zh-v1.5')
  expect(pinned.revision).toBe('75c43b069aac4d136ba6bc1122f995fedcfd2781')
  expect(pinned.dimensions).toBe(512)
  expect(pinned.license).toBe('MIT')
  expect(pinned.files[0]?.path).toBe('onnx/model_quantized.onnx')
  expect(pinned.files.some(f => f.path === 'onnx/model.onnx')).toBe(false)
})

it('derives cache paths and download URLs from the lock', () => {
  const c = config()
  expect(modelRoot(c)).toBe(join(root, 'models'))
  expect(modelDir(c, lock)).toBe(join(root, 'models', 'Xenova/fake-model'))
  expect(assetPath(c, lock, files[1] as AssetFile)).toBe(join(root, 'models', 'Xenova/fake-model', 'onnx/model.onnx'))
  expect(assetUrl('https://hf-mirror.com/', lock, files[0] as AssetFile))
    .toBe('https://hf-mirror.com/Xenova/fake-model/resolve/rev1/config.json')
})

it('requires files only for the pinned quantized precision', () => {
  expect(requiredFiles(config(), lock)).toHaveLength(2)
  expect(requiredFiles(config({ quantized: false }), lock)).toHaveLength(0)
})

it('detects platform support without loading a model', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', arch: 'x64' })
  expect(platformSupported()).toBe(true)
  vi.stubGlobal('process', { ...process, platform: 'darwin', arch: 'x64' })
  expect(platformSupported()).toBe(false)
})

it('checks cache completeness by size and verifies by hash', async () => {
  const c = config()
  expect(cacheComplete(c, lock)).toBe(false)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(false)
  await writeAsset(c, files[0] as AssetFile, content)
  expect(cacheComplete(c, lock)).toBe(false)
  await writeAsset(c, files[1] as AssetFile, content)
  expect(cacheComplete(c, lock)).toBe(true)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(true)
  await writeAsset(c, files[1] as AssetFile, Buffer.from('corrupted asset payload'))
  expect(cacheComplete(c, lock)).toBe(true)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(false)
  await writeAsset(c, files[1] as AssetFile, Buffer.from('short'))
  expect(cacheComplete(c, lock)).toBe(false)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(false)
  const full = config({ quantized: false })
  expect(cacheComplete(full, lock)).toBe(false)
  expect(await verifyRuntime(full, lock, new AbortController().signal)).toBe(false)
})

it('rejects a cached asset that is not a regular file', async () => {
  const c = config()
  await writeAsset(c, files[1] as AssetFile, content)
  await mkdir(assetPath(c, lock, files[0] as AssetFile), { recursive: true })
  await expect(verifyRuntime(c, lock, new AbortController().signal)).rejects.toThrow(/not a regular file/)
})

it('surfaces a filesystem error that is not a missing file', async () => {
  const blocked: ModelLock = {
    ...lock, files: [{ path: 'config.json\0', bytes: content.length, sha256: sha } satisfies AssetFile],
  }
  await expect(verifyRuntime(config(), blocked, new AbortController().signal))
    .rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
})

it('downloads and verifies every pinned file, then reuses it without re-probing', async () => {
  const c = config()
  const fetcher = responsive()
  vi.stubGlobal('fetch', fetcher)
  await prepareRuntime(c, lock, new AbortController().signal)
  expect(await readFile(assetPath(c, lock, files[1] as AssetFile))).toEqual(content)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(true)
  fetcher.mockClear()
  await prepareRuntime(c, lock, new AbortController().signal)
  expect(fetcher).not.toHaveBeenCalled()
})

it('reuses an already verified file inside the same preparation pass', async () => {
  const c = config()
  await writeAsset(c, files[0] as AssetFile, content)
  const fetcher = responsive()
  vi.stubGlobal('fetch', fetcher)
  await prepareRuntime(c, lock, new AbortController().signal)
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/config.json'))).toHaveLength(0)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(true)
})

const hangingGet = () => {
  let gets = 0
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return new Response(null, { status: 200 })
    gets += 1
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new Error('download aborted')) }, { once: true })
    })
  })
  return { fetcher, gets: () => gets }
}

it('reports a deadline exceeded during a download as a timeout', async () => {
  const controller = new AbortController()
  const { fetcher, gets } = hangingGet()
  vi.stubGlobal('fetch', fetcher)
  const pending = prepareRuntime(config(), lock, controller.signal)
  await vi.waitFor(() => { expect(gets()).toBe(1) })
  controller.abort(new TimeoutReason('EMBEDDING_PREPARE_TIMEOUT', 1))
  await expect(pending).rejects.toMatchObject({ download: { reason: 'timeout' } })
})

it('rethrows the original failure when a download is cancelled by the caller', async () => {
  const controller = new AbortController()
  const { fetcher, gets } = hangingGet()
  vi.stubGlobal('fetch', fetcher)
  const pending = prepareRuntime(config(), lock, controller.signal)
  await vi.waitFor(() => { expect(gets()).toBe(1) })
  controller.abort(new Error('caller cancelled'))
  await expect(pending).rejects.toThrow('download aborted')
})

it('falls back to the next mirror when the first returns an HTTP error', async () => {
  const c = config({ modelOrigins: ['https://bad.example', 'https://good.example'] })
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return new Response(null, { status: 404 })
    return url.startsWith('https://bad.example') ? new Response(null, { status: 500 }) : new Response(content)
  })
  vi.stubGlobal('fetch', fetcher)
  await prepareRuntime(c, lock, new AbortController().signal)
  expect(await verifyRuntime(c, lock, new AbortController().signal)).toBe(true)
  expect(fetcher.mock.calls.some(([u]) => u.startsWith('https://bad.example'))).toBe(true)
  expect(fetcher.mock.calls.some(([u]) => u.startsWith('https://good.example'))).toBe(true)
})

it('throws when every mirror fails', async () => {
  const c = config({ modelOrigins: ['https://bad1.example', 'https://bad2.example'] })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD' ? new Response(null, { status: 404 }) : new Response(null, { status: 500 })))
  await expect(prepareRuntime(c, lock, new AbortController().signal))
    .rejects.toMatchObject({ download: { reason: 'http' } })
})

it('rejects oversized or mismatched bytes without accepting them', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.concat([content, content]))))
  await expect(prepareRuntime(config(), lock, new AbortController().signal))
    .rejects.toMatchObject({ download: { reason: 'integrity' } })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.from('corrupted asset payload'))))
  await expect(prepareRuntime(config(), lock, new AbortController().signal))
    .rejects.toMatchObject({ download: { reason: 'integrity' } })
})

it('reports network failures with a named reason', async () => {
  const c = config({ modelOrigin: 'https://offline.example' })
  vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('no dns'), { code: 'ENOTFOUND' }) }))
  await expect(prepareRuntime(c, lock, new AbortController().signal))
    .rejects.toMatchObject({ download: { reason: 'network' } })
})

it('refuses to prepare full-precision weights that are not pinned', async () => {
  await expect(prepareRuntime(config({ quantized: false }), lock, new AbortController().signal))
    .rejects.toMatchObject({ download: { reason: 'unsupported' } })
})

it('stops immediately when preparation is cancelled', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(prepareRuntime(config(), lock, controller.signal)).rejects.toThrow()
})
