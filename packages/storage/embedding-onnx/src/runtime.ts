/** Verified, release-pinned model assets and on-demand download for the ONNX embedding provider. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { Config } from './config.ts'
import { orderModelSources } from './model-sources.ts'
import { EmbeddingDownloadError, classifyDownloadFailure } from './download-error.ts'

/** One release-pinned file inside the model repository. */
export interface AssetFile {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

/** Checked-in lock describing the pinned model, its revision, and every required file. */
export interface ModelLock {
  readonly id: string
  readonly repo: string
  readonly revision: string
  readonly license: string
  readonly dimensions: number
  readonly files: readonly AssetFile[]
}

/** Platforms for which the ONNX runtime publishes a prebuilt binary. */
const SUPPORTED_PLATFORMS = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']

/**
 * Whether the current platform can run the ONNX runtime without loading a model.
 * @returns true when `onnxruntime-node` ships a binary for the host platform and architecture.
 */
export function platformSupported(): boolean {
  return SUPPORTED_PLATFORMS.includes(`${process.platform}-${process.arch}`)
}

/**
 * Parse the checked-in asset lock.
 * @returns the pinned model description.
 */
export function readLock(): ModelLock {
  return JSON.parse(readFileSync(new URL('../runtime/assets.json', import.meta.url), 'utf8')) as ModelLock
}

/**
 * Parent directory that local model files are resolved against.
 * @param config - provider configuration supplying the data root.
 * @returns absolute directory holding every pinned model repository.
 */
export function modelRoot(config: Config): string {
  return join(config.dataRoot, 'models')
}

/**
 * Directory holding one pinned model repository.
 * @param config - provider configuration supplying the data root.
 * @param lock - pinned model identity whose repository is named.
 * @returns absolute directory for that repository's files.
 */
export function modelDir(config: Config, lock: ModelLock): string {
  return join(modelRoot(config), lock.repo)
}

/**
 * Absolute local path for one locked file.
 * @param config - provider configuration supplying the data root.
 * @param lock - pinned model identity owning the file.
 * @param file - locked file entry naming the relative path.
 * @returns absolute path where that file is cached.
 */
export function assetPath(config: Config, lock: ModelLock, file: AssetFile): string {
  return join(modelDir(config, lock), file.path)
}

/**
 * Hugging Face-compatible download URL for one locked file on a given origin.
 * @param origin - mirror base URL, with or without a trailing slash.
 * @param lock - pinned model identity naming the repository and revision.
 * @param file - locked file entry naming the relative path.
 * @returns URL resolving that file at the pinned revision on that origin.
 */
export function assetUrl(origin: string, lock: ModelLock, file: AssetFile): string {
  return `${origin.replace(/\/+$/, '')}/${lock.repo}/resolve/${lock.revision}/${file.path}`
}

/**
 * Files the provider must load given the selected precision.
 * @param config - provider configuration selecting the precision.
 * @param lock - pinned model identity listing the locked files.
 * @returns locked files for the selected precision, empty when none are pinned.
 */
export function requiredFiles(config: Config, lock: ModelLock): readonly AssetFile[] {
  return config.quantized ? lock.files : []
}

async function matches(path: string, file: AssetFile, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Embedding asset is not a regular file: ${path}`)
    if (info.size !== file.bytes) return false
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal })) digest.update(chunk as Buffer)
    return digest.digest('hex') === file.sha256
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

/**
 * Check cached files by size only, without hashing or network access.
 * @param config - selected precision and cache root.
 * @param lock - pinned file set.
 * @returns true when every required file exists with its pinned byte size.
 */
export function cacheComplete(config: Config, lock: ModelLock): boolean {
  const files = requiredFiles(config, lock)
  if (files.length === 0) return false
  return files.every((file) => {
    const path = assetPath(config, lock, file)
    try {
      return statSync(path).isFile() && statSync(path).size === file.bytes
    } catch (_missing) {
      return false
    }
  })
}

/**
 * Verify every required file against its pinned size and hash.
 * @param config - selected precision and cache root.
 * @param lock - pinned file set.
 * @param signal - preparation cancellation or deadline.
 * @returns true when all required files are present and uncorrupted.
 */
export async function verifyRuntime(config: Config, lock: ModelLock, signal: AbortSignal): Promise<boolean> {
  const files = requiredFiles(config, lock)
  if (files.length === 0) return false
  try {
    await Promise.all(files.map(file => stat(assetPath(config, lock, file))))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
  for (const file of files) if (!await matches(assetPath(config, lock, file), file, signal)) return false
  signal.throwIfAborted()
  return true
}

async function downloadFile(url: string, destination: string, file: AssetFile, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const partial = `${destination}.${randomUUID()}.part`
  const source = new URL(url).origin
  try {
    await mkdir(dirname(destination), { recursive: true })
    const response = await fetch(url, { signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new EmbeddingDownloadError({ file: file.path, source, reason: 'http', status: response.status })
    }
    const digest = createHash('sha256')
    let completed = 0
    const hashing = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      completed += chunk.length
      if (completed > file.bytes) {
        callback(new EmbeddingDownloadError({ file: file.path, source, reason: 'integrity' })); return
      }
      digest.update(chunk); callback(null, chunk)
    } })
    await pipeline(response.body, hashing, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal })
    if (completed !== file.bytes || digest.digest('hex') !== file.sha256) {
      throw new EmbeddingDownloadError({ file: file.path, source, reason: 'integrity' })
    }
    signal.throwIfAborted()
    await rename(partial, destination)
  } catch (error) {
    const timedOut = timeoutOf(signal)
    if (signal.aborted && !timedOut || error instanceof EmbeddingDownloadError) throw error
    throw new EmbeddingDownloadError({ file: file.path, source,
      reason: timedOut ? 'timeout' : classifyDownloadFailure(error) }, { cause: error })
  } finally {
    await rm(partial, { force: true })
  }
}

/**
 * Download any missing or corrupted pinned files. Each download is hashed before it is
 * published, so a verified file is reused without re-probing and a hash mismatch never accepts bytes.
 * @param config - cache root, origins, and selected precision.
 * @param lock - pinned file set.
 * @param signal - preparation cancellation or deadline.
 */
export async function prepareRuntime(config: Config, lock: ModelLock, signal: AbortSignal): Promise<void> {
  const files = requiredFiles(config, lock)
  if (files.length === 0) throw new EmbeddingDownloadError({ file: 'onnx/model.onnx', source: '', reason: 'unsupported' })
  const origins = config.modelOrigin === undefined ? config.modelOrigins : [config.modelOrigin]
  for (const file of files) {
    const destination = assetPath(config, lock, file)
    if (await matches(destination, file, signal)) continue
    const urls = await orderModelSources(origins.map(origin => assetUrl(origin, lock, file)),
      config.modelProbeTimeoutMs, signal)
    for (const [index, url] of urls.entries()) {
      try {
        await downloadFile(url, destination, file, signal)
        break
      } catch (error) {
        const final = index === urls.length - 1
        if (signal.aborted || !(error instanceof EmbeddingDownloadError) || final) throw error
      }
    }
  }
}
