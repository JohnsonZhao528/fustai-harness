/** Desktop profile initialization and native recovery. */

import { createHash } from 'node:crypto'
import {
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  closeSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  DESKTOP_HOST_PACKAGE,
  desktopCorePackageOverrides,
  verifyDesktopCorePackageSet,
} from './core-package-set.ts'
import type { DesktopPaths } from './paths.ts'
import type { DesktopRelease } from './release.ts'
import { readDesktopRuntime, type DesktopRuntimeFile } from './runtime-tree.ts'
import {
  initProfile, PROFILE_TEMPLATES, readProfileManifest, removeLinkProjections, sanitizeProfile, writeProfileBundles,
  type ProfileTemplate,
} from '@deepseek-ai/dsh-app-boot'

const PROJECT_NAME = '@deepseek-ai/dsh-desktop-runtime'
const DSH_PACKAGE = '@deepseek-ai/dsh'
const CORE_BUILD_PACKAGE = '@deepseek-ai/dsh-subprocess-local'
const WEB_PROFILE = PROFILE_TEMPLATES.web as ProfileTemplate
/** Shipped bundle that registers this Desktop as a Host for FustAI Harness mobile clients. */
const MOBILE_BUNDLE = 'ds-harness-remote'
/** Vendored mobile plugin staged beside the runtime project metadata. */
export const MOBILE_VENDOR_DIR = 'vendor/ds-harness-remote'
/** Bundles shipped by earlier releases; {@link MOBILE_BUNDLE} replaces both. */
const LEGACY_MOBILE_BUNDLES = ['dsh-plugin-mobile-gateway', 'dsh-mobile']
/** Profile-relative directory holding shipped bundle packages, outside pnpm's pruning. */
const BUNDLED_STAGING_DIR = 'vendor'
/** Profile-relative record of the bundle bytes each profile already holds. */
const BUNDLED_STAGE_RECORD = 'stage-record.json'
const DESKTOP_BUNDLES = [...WEB_PROFILE.bundles, MOBILE_BUNDLE]
/** Shipped bundles copied into the profile because the loader resolves them from disk, not from `app.asar`. */
const BUNDLED_PLUGIN_PACKAGES = [MOBILE_BUNDLE]
const WORKSPACE_SETTINGS = 'nodeLinker: hoisted\nautoInstallPeers: false\n'
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, { mode: 0o600 })
}

function workspaceFile(overrides: Readonly<Record<string, string>> = {}): string {
  const entries = Object.entries(overrides).sort(([left], [right]) => left.localeCompare(right))
  const overrideSection = entries.length === 0
    ? ''
    : `overrides:\n${entries.map(([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`).join('\n')}\n`
  if (entries.length === 0) return `packages:\n  - .\n\n${WORKSPACE_SETTINGS}`
  const coreBuildSpec = overrides[CORE_BUILD_PACKAGE]
  const coreBuildKey = coreBuildSpec === undefined
    ? CORE_BUILD_PACKAGE
    : `${CORE_BUILD_PACKAGE}@${coreBuildSpec.replace('file:./', 'file:')}`
  return `packages:\n  - .\n\n${overrideSection}${WORKSPACE_SETTINGS}allowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  ${JSON.stringify(coreBuildKey)}: true\n  # The local ONNX embedding runtime copies its platform-specific ONNX binary during install.\n  onnxruntime-node: true\n  # Image preprocessing pulled in by @huggingface/transformers; the text-only embedding provider never calls it.\n  sharp: false\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
}

function migrateProfileSettings(projectDir: string): void {
  const path = join(projectDir, 'pnpm-workspace.yaml')
  if (!existsSync(path)) return
  const legacy = `packages:\n  - .\n\n${WORKSPACE_SETTINGS}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "${CORE_BUILD_PACKAGE}": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === legacy) {
    writeFileSync(path, workspaceFile())
  }
}

/** Initializes the Desktop profile and disables third-party bundles during recovery. */
export class DesktopProjectManager {
  /**
   * @param paths - Electron-owned package state and reserved desktop profile paths.
   * @param runtime - location of the bundled application runtime.
   */
  constructor(
    readonly paths: DesktopPaths,
    readonly runtime: { readonly dsh: string },
  ) {}

  /**
   * Back up the profile patch and disable third-party bundles without loading application resources.
   * The caller must stop the Host first.
   * @returns Backup path after the locked profile write, or undefined if the patch was absent.
   */
  async disableAllPlugins(): Promise<string | undefined> {
    return this.withLock(() => sanitizeProfile('dsh', this.paths.profile, DESKTOP_BUNDLES))
  }

  /**
   * Load application metadata and prepare the external plugin profile without installing packages.
   */
  async applyRelease(): Promise<void> {
    await this.withLock(() => {
      // Validation only: an unreadable or mismatched runtime descriptor stops preparation before the Host starts.
      const runtime = readDesktopRuntime(this.runtime.dsh)
      migrateProfileSettings(this.paths.profile)
      const staged = stageBundledPlugins(this.runtime.dsh, runtime.files, this.paths.profile)
      createPluginProfile(this.paths.profile, staged)
      removeLinkProjections(this.paths.profile)
    })
  }

  private async withLock<T>(operation: () => T | Promise<T>): Promise<T> {
    mkdirSync(this.paths.profile, { recursive: true, mode: 0o700 })
    const lockPath = join(realpathSync(this.paths.profile), 'lock')
    let descriptor: number
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const lock = lstatSync(lockPath)
        if (lock.isSymbolicLink() || !lock.isFile()) {
          throw new Error('desktop project: profile lock is not a regular file')
        }
        const owner = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
        let active = !Number.isSafeInteger(owner) || owner <= 0
        if (!active) {
          try {
            process.kill(owner, 0)
            active = true
          } catch (signalError) {
            active = (signalError as NodeJS.ErrnoException).code !== 'ESRCH'
          }
        }
        if (active) throw new Error('desktop project: another profile operation is active')
        unlinkSync(lockPath)
        descriptor = openSync(lockPath, 'wx', 0o600)
      } else {
        throw error
      }
    }
    try {
      writeSync(descriptor, `${String(process.pid)}\n`)
      fsyncSync(descriptor)
      return await operation()
    } finally {
      closeSync(descriptor)
      unlinkSync(lockPath)
    }
  }
}

/** Create build-only project metadata for materializing the signed runtime. */
export function createRuntimeProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const packageSet = verifyDesktopCorePackageSet(projectDir, release.dshVersion)
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: {
      ...desktopCorePackageOverrides(packageSet),
      [MOBILE_BUNDLE]: `file:./${MOBILE_VENDOR_DIR}`,
    },
    dsh: { profile: { bundles: [...DESKTOP_BUNDLES] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(
    join(projectDir, 'pnpm-workspace.yaml'),
    workspaceFile(desktopCorePackageOverrides(packageSet)),
    { mode: 0o600 },
  )
}

/**
 * Create metadata for the unpackaged development project that links the current workspace.
 * @param projectDir - Disposable development profile directory.
 * @param release - Desktop release identity; linked dsh packages use its independent `dshVersion`.
 */
export function createDevelopmentProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: {
      [DSH_PACKAGE]: release.dshVersion,
      [DESKTOP_HOST_PACKAGE]: release.dshVersion,
    },
    dsh: { profile: { bundles: [...DESKTOP_BUNDLES] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(join(projectDir, 'pnpm-workspace.yaml'), workspaceFile(), { mode: 0o600 })
}

/**
 * Activate the shipped bundles in a profile created by an earlier release, and retire the bundles they replace.
 * The retired packages' `file:` dependencies are dropped because their vendored directories no longer ship.
 * A staged bundle the manifest does not declare gains a `link:` dependency: pnpm prunes a `node_modules` entry
 * it has no declaration for, which would leave the bundle selected but its package unreadable.
 * @param projectDir - Desktop profile directory holding the profile manifest.
 * @param staged - Bundle names {@link stageBundledPlugins} staged inside this profile.
 */
function enableDesktopBundles(projectDir: string, staged: readonly string[]): void {
  const manifest = readProfileManifest('dsh', projectDir)
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const dependencies = manifest.dependencies ?? {}
  const retired = LEGACY_MOBILE_BUNDLES.some(name => bundles.includes(name) || dependencies[name] !== undefined)
  const next = bundles.filter(bundle => !LEGACY_MOBILE_BUNDLES.includes(bundle))
  if (!next.includes(MOBILE_BUNDLE)) next.push(MOBILE_BUNDLE)
  const kept = Object.fromEntries(Object.entries(dependencies).filter(([name]) => !LEGACY_MOBILE_BUNDLES.includes(name)))
  const declared = staged.filter(name => next.includes(name) && kept[name] === undefined)
  if (!retired && declared.length === 0 && next.length === bundles.length) return
  for (const name of declared) kept[name] = `link:./${BUNDLED_STAGING_DIR}/${name}`
  writeProfileBundles(projectDir, manifest.dependencies === undefined && declared.length === 0
    ? manifest
    : { ...manifest, dependencies: kept }, next)
}

/**
 * Identify the shipped bytes of one bundle package so a release can detect replaced content without an
 * in-bundle version edit.
 * @param runtimeFiles - Sealed inventory of the shipped `dsh` runtime tree, sorted by path.
 * @param name - Bundle package name.
 * @param sourceManifest - Path to the shipped package manifest.
 * @returns A digest over the bundle's recorded file digests and executable flags, its declared version when the
 * inventory does not cover it, or undefined when neither identifies the package.
 */
function bundleFingerprint(runtimeFiles: readonly DesktopRuntimeFile[], name: string, sourceManifest: string): string | undefined {
  const prefix = `node_modules/${name}/`
  const entries = runtimeFiles.filter(file => file.path.startsWith(prefix))
  if (entries.length === 0) {
    const version = packageVersion(sourceManifest)
    return version === undefined ? undefined : `version:${version}`
  }
  const hash = createHash('sha256')
  for (const file of entries) hash.update(`${file.path}|${file.sha256}|${file.executable ? 'x' : '-'};`)
  return hash.digest('hex')
}

/**
 * Read the bundle bytes the profile currently holds.
 * @param path - Profile stage record, absent on the first launch and in a profile staged by an earlier release.
 * @returns Recorded fingerprints keyed by bundle name.
 */
function readStageRecord(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('desktop project: bundled plugin stage record is not an object')
  }
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/**
 * Stage each shipped bundle package inside the profile and link it into `node_modules`.
 * The Host is plain Node, so a package that exists only inside `app.asar` never mounts, and a package copied
 * straight into `node_modules` is pruned by the next install. Staging beside the profile plus the dependency
 * {@link enableDesktopBundles} writes keeps the shipped gateway loadable across releases and installs.
 * A staged copy is replaced whenever the shipped bytes change, keyed on the descriptor's recorded digests, so a
 * Desktop release that republishes a bundle refreshes every profile without editing a version inside that bundle.
 * @param runtimeDsh - directory of the shipped `dsh` runtime tree.
 * @param runtimeFiles - Sealed inventory of that tree; its recorded digests detect replaced bundle bytes.
 * @param projectDir - Desktop profile directory.
 * @returns the bundle names staged for this release.
 */
function stageBundledPlugins(runtimeDsh: string, runtimeFiles: readonly DesktopRuntimeFile[], projectDir: string): string[] {
  const staged: string[] = []
  const recordPath = join(projectDir, BUNDLED_STAGING_DIR, BUNDLED_STAGE_RECORD)
  const recorded = readStageRecord(recordPath)
  const next: Record<string, string> = {}
  for (const name of BUNDLED_PLUGIN_PACKAGES) {
    const source = join(runtimeDsh, 'node_modules', name)
    const sourceManifest = join(source, 'package.json')
    // A missing source is a packaging gap; skip rather than brick the profile.
    if (!existsSync(sourceManifest)) continue
    const directory = join(projectDir, BUNDLED_STAGING_DIR, name)
    const stagedManifest = join(directory, 'package.json')
    const fingerprint = bundleFingerprint(runtimeFiles, name, sourceManifest)
    if (fingerprint !== undefined) next[name] = fingerprint
    // A deleted staging directory is not proven by the record alone, so it is re-staged.
    if (fingerprint === undefined
      ? packageVersion(stagedManifest) !== packageVersion(sourceManifest)
      : recorded[name] !== fingerprint || !existsSync(stagedManifest)) {
      removeEntry(directory)
      copyTree(source, directory)
    }
    const mounted = join(projectDir, 'node_modules', name)
    if (!linksTo(mounted, directory)) {
      mkdirSync(join(projectDir, 'node_modules'), { recursive: true, mode: 0o700 })
      removeEntry(mounted)
      symlinkSync(directory, mounted, process.platform === 'win32' ? 'junction' : 'dir')
    }
    staged.push(name)
  }
  if (Object.keys(next).length > 0) {
    mkdirSync(join(projectDir, BUNDLED_STAGING_DIR), { recursive: true, mode: 0o700 })
    writeJson(recordPath, next)
  }
  return staged
}

/**
 * @param mounted - `node_modules` entry to inspect.
 * @param directory - staging directory the entry must resolve to.
 * @returns whether the entry already links to the staged directory.
 */
function linksTo(mounted: string, directory: string): boolean {
  if (lstatSync(mounted, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return false
  try {
    return realpathSync(mounted) === realpathSync(directory)
  } catch {
    return false
  }
}

function packageVersion(manifestPath: string): string | undefined {
  if (!existsSync(manifestPath)) return undefined
  const manifest = parseVendoredManifest(manifestPath)
  return typeof manifest.version === 'string' ? manifest.version : undefined
}

/**
 * Read a manifest that ships as source text, tolerating the UTF-8 BOM an editor or script can prepend.
 * `readFileSync` keeps the BOM as U+FEFF and `JSON.parse` rejects it, which would stop {@link stageBundledPlugins}
 * from reading the bundle's identity and prevent the Desktop from starting. {@link verifyVendoredBundle} rejects
 * the same files during packaging.
 * @param path - Absolute manifest path.
 * @returns Parsed manifest.
 */
function parseVendoredManifest(path: string): { version?: unknown } {
  const text = readFileSync(path, 'utf8')
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as { version?: unknown }
}

function removeEntry(path: string): void {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry === undefined) return
  // Junctions and symlinks point at user-chosen directories; remove the link itself, never its target.
  if (entry.isSymbolicLink()) rmdirSync(path)
  else rmSync(path, { recursive: true, force: true })
}

function copyTree(source: string, target: string): void {
  mkdirSync(target, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(source)) {
    const from = join(source, name)
    const to = join(target, name)
    if (statSync(from).isDirectory()) copyTree(from, to)
    else writeFileSync(to, readFileSync(from), { mode: 0o600 })
  }
}

/**
 * Create the first external plugin profile without running a package manager.
 * @param projectDir - Desktop profile directory.
 * @param staged - Bundle names already staged inside the profile by {@link stageBundledPlugins}.
 */
export function createPluginProfile(projectDir: string, staged: readonly string[] = []): void {
  initProfile(projectDir, DESKTOP_BUNDLES)
  enableDesktopBundles(projectDir, staged)
}
