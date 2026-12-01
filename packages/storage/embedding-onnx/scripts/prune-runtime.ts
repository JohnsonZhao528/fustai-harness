/**
 * Packaging step: delete the `onnxruntime-node` platform directories the product does not
 * ship, keeping the installed runtime near its packaged size. Wired into the package build
 * as its `build:done` hook and runnable directly with
 * `pnpm --filter @deepseek-ai/dsh-embedding-onnx run prune`; pass `--dry-run` to report the
 * planned removals without deleting anything.
 */
import { readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  onnxRuntimePlatformsToPrune,
  resolveShippedPlatforms,
  runtimePlatformKey,
  SHIPPED_ONNX_PLATFORMS_ENV,
  type RuntimePlatformDir,
} from '../src/runtime-prune.ts'

/** Resolve the installed `onnxruntime-node` package directory. */
function onnxRuntimeDir(): string {
  const require = createRequire(import.meta.url)
  return dirname(require.resolve('onnxruntime-node/package.json'))
}

/** Subdirectory names of `dir`, or none when it does not exist. */
function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir).filter(name => statSync(join(dir, name)).isDirectory())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Every `bin/<api>/<platform>/<arch>` directory in the installed runtime. */
function installedPlatformDirs(root: string): RuntimePlatformDir[] {
  const dirs: RuntimePlatformDir[] = []
  for (const api of subdirectories(join(root, 'bin'))) {
    for (const platform of subdirectories(join(root, 'bin', api))) {
      for (const arch of subdirectories(join(root, 'bin', api, platform))) dirs.push({ api, platform, arch })
    }
  }
  return dirs
}

/**
 * Prune the installed runtime, or report the planned removals under `--dry-run`.
 * @param argv - script arguments; `--dry-run` reports without deleting.
 * @param env - environment supplying `DSH_EMBEDDING_ONNX_RUNTIME_PLATFORMS`.
 * @returns one line per removed directory, then a line naming the kept platforms.
 */
export function pruneRuntime(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): string[] {
  const dryRun = argv.includes('--dry-run')
  const root = onnxRuntimeDir()
  const shipped = resolveShippedPlatforms(env[SHIPPED_ONNX_PLATFORMS_ENV])
  const installed = installedPlatformDirs(root)
  const doomed = onnxRuntimePlatformsToPrune(installed, shipped)
  const kept = new Set(installed.filter(dir => !doomed.includes(dir)).map(runtimePlatformKey))
  const lines = doomed.map((dir) => {
    const target = join(root, 'bin', dir.api, dir.platform, dir.arch)
    if (!dryRun) rmSync(target, { recursive: true, force: true })
    return `${dryRun ? 'would remove' : 'removed'} ${target}`
  })
  lines.push(`kept: ${kept.size === 0 ? '(none)' : [...kept].join(', ')}`)
  return lines
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const line of pruneRuntime()) console.log(line)
}
