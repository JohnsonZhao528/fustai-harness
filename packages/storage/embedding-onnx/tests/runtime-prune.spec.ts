/** The build step keeps only the platform binaries the product ships and deletes every other platform directory. */
import { expect, it } from 'vitest'
import {
  onnxRuntimePlatformsToPrune,
  resolveShippedPlatforms,
  runtimePlatformKey,
  SHIPPED_ONNX_PLATFORMS,
  SHIPPED_ONNX_PLATFORMS_ENV,
  type RuntimePlatformDir,
} from '../src/runtime-prune.ts'

const napi = (platform: string, arch: string): RuntimePlatformDir => ({ api: 'napi-v6', platform, arch })

it('keys a platform directory by its platform and architecture', () => {
  expect(runtimePlatformKey({ platform: 'darwin', arch: 'arm64' })).toBe('darwin-arm64')
})

it('prunes every platform directory the product does not ship', () => {
  const installed = [napi('darwin', 'arm64'), napi('darwin', 'x64'), napi('linux', 'x64'), napi('win32', 'x64')]
  expect(onnxRuntimePlatformsToPrune(installed, SHIPPED_ONNX_PLATFORMS)).toEqual([
    napi('darwin', 'x64'),
    napi('linux', 'x64'),
  ])
})

it('keeps an empty installation empty', () => {
  expect(onnxRuntimePlatformsToPrune([], SHIPPED_ONNX_PLATFORMS)).toEqual([])
})

it('defaults to the shipped platforms when no override is set', () => {
  expect(resolveShippedPlatforms(undefined)).toBe(SHIPPED_ONNX_PLATFORMS)
})

it('falls back to the shipped platforms for an empty override', () => {
  expect(resolveShippedPlatforms('')).toEqual(SHIPPED_ONNX_PLATFORMS)
  expect(resolveShippedPlatforms(' , ')).toEqual(SHIPPED_ONNX_PLATFORMS)
})

it('trims and keeps each override key', () => {
  expect(resolveShippedPlatforms(' darwin-arm64 , win32-x64 ')).toEqual(['darwin-arm64', 'win32-x64'])
})

it('fails loud on a token that is not a platform key', () => {
  expect(() => resolveShippedPlatforms('darwin-arm64,broken'))
    .toThrow(`${SHIPPED_ONNX_PLATFORMS_ENV} token "broken" is not a <platform>-<arch> key`)
})
