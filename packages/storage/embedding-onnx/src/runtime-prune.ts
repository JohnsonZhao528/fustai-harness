/** Pruning of the installed `onnxruntime-node` payload to the platform binaries the packaged product ships. */

/** One `<onnxruntime-node>/bin/<api>/<platform>/<arch>` directory carrying a platform's native ONNX Runtime. */
export interface RuntimePlatformDir {
  /** napi version directory, for example `napi-v3` or `napi-v6`. */
  readonly api: string
  /** Node platform segment, for example `win32`. */
  readonly platform: string
  /** Node architecture segment, for example `x64`. */
  readonly arch: string
}

/**
 * Platform/architecture keys the packaged product ships the ONNX Runtime for: the Desktop
 * release targets that `onnxruntime-node` publishes a binary for, `darwin-arm64` and
 * `win32-x64`. Intel macOS (`darwin-x64`) is absent because `onnxruntime-node` publishes no
 * darwin-x64 binary, so that environment stays on the keyword and alias recall path.
 */
export const SHIPPED_ONNX_PLATFORMS: readonly string[] = ['darwin-arm64', 'win32-x64']

/** Environment variable overriding {@link SHIPPED_ONNX_PLATFORMS} with a comma-separated `<platform>-<arch>` list. */
export const SHIPPED_ONNX_PLATFORMS_ENV = 'DSH_EMBEDDING_ONNX_RUNTIME_PLATFORMS'

/**
 * Key identifying a platform directory against the shipped set.
 * @param dir - platform directory whose platform and architecture segments name the key.
 * @returns the `<platform>-<arch>` key.
 */
export function runtimePlatformKey(dir: Pick<RuntimePlatformDir, 'platform' | 'arch'>): string {
  return `${dir.platform}-${dir.arch}`
}

/**
 * Platform directories to delete from the installed runtime.
 * @param installed - platform directories present under `<onnxruntime-node>/bin`.
 * @param shipped - platform keys that ship; every other directory is unused.
 * @returns the directories to delete, in input order.
 */
export function onnxRuntimePlatformsToPrune(
  installed: readonly RuntimePlatformDir[],
  shipped: readonly string[],
): RuntimePlatformDir[] {
  const kept = new Set(shipped)
  return installed.filter(dir => !kept.has(runtimePlatformKey(dir)))
}

const PLATFORM_KEY = /^[a-z0-9]+-[a-z0-9]+$/

/**
 * Resolve the shipped platform keys, defaulting to {@link SHIPPED_ONNX_PLATFORMS}.
 * A token that is not a `<platform>-<arch>` key fails loud rather than silently
 * pruning a platform the operator meant to keep.
 * @param override - comma-separated `<platform>-<arch>` keys, or undefined for the default.
 * @returns the shipped platform keys to keep.
 */
export function resolveShippedPlatforms(override: string | undefined): readonly string[] {
  if (override === undefined) return SHIPPED_ONNX_PLATFORMS
  const keys = override.split(',').map(token => token.trim()).filter(token => token !== '')
  if (keys.length === 0) return SHIPPED_ONNX_PLATFORMS
  for (const key of keys) {
    if (!PLATFORM_KEY.test(key)) {
      throw new Error(`${SHIPPED_ONNX_PLATFORMS_ENV} token "${key}" is not a <platform>-<arch> key`)
    }
  }
  return keys
}
