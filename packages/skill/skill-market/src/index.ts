/**
 * Skill market Host service behind `ctx.remote.skillMarket`. It reads
 * configured index documents, verifies and installs skill packages, and keeps
 * the install records that the Skills page renders.
 * @module @deepseek-ai/dsh-skill-market
 */

import z from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import {
  isNewerVersion,
  parseSkillIndex,
  validateMarketUrl,
  type CatalogSkill,
} from './catalog.ts'
import { downloadBytes, downloadJson } from './download.ts'
import { BUILTIN_SKILLS } from './builtin.ts'
import {
  disableSkill,
  enableSkill,
  installBundledSkill,
  installSkillPackage,
  isStructureFailure,
  removeSkillDirectory,
  sha256Hex,
  type SkillRoots,
} from './installer.ts'
import { skillMarketDomain, type InstalledSkill } from './storage.ts'
import type {
  SkillMarketEntry,
  SkillMarketIndexRequest,
  SkillMarketInstallRequest,
  SkillMarketMutationResult,
  SkillMarketNameRequest,
  SkillMarketSetEnabledRequest,
  SkillMarketSnapshot,
  SkillMarketSource,
} from './types.ts'

export type * from './types.ts'
export { skillMarketDomain } from './storage.ts'
export type { InstalledSkill } from './storage.ts'
export { parseSkillIndex, isNewerVersion, SkillIndexError } from './catalog.ts'
export { parseSkillManifest, sha256Hex, SkillInstallError } from './installer.ts'
export { readTarGz, normalizeArchivePath, ArchiveError } from './archive.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Skill market catalog, installer, and install records. */
    skillMarket: SkillMarketService
  }
}

/** Default market index cache lifetime. */
const DEFAULT_INDEX_CACHE_SECONDS = 300

/** Default per-request timeout for index and package reads. */
const DEFAULT_FETCH_TIMEOUT_MS = 20_000

/** Default ceiling for one index document. */
const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024

/** Default ceiling for one skill package. */
const DEFAULT_MAX_PACKAGE_BYTES = 20 * 1024 * 1024

/** Configuration for the skill market. */
export interface Config {
  /** Index URLs read on startup; page-added URLs are stored separately. */
  indexes: string[]
  /** Seconds a successfully fetched index stays cached. */
  indexCacheSeconds: number
  /** Timeout for index and package requests, in milliseconds. */
  fetchTimeoutMs: number
  /** Maximum bytes for one index document. */
  maxIndexBytes: number
  /** Maximum bytes for one skill package. */
  maxPackageBytes: number
  /** Skills root; empty selects `<dshHome>/skills`. */
  installRoot: string
}

/** Cached index document. */
interface IndexCacheEntry {
  /** Epoch milliseconds of the successful fetch. */
  readonly at: number
  /** Parsed rows from this source. */
  readonly skills: readonly CatalogSkill[]
}

/** Loaded catalog plus per-source health. */
interface CatalogLoad {
  /** Deduplicated catalog rows in source order. */
  readonly skills: readonly CatalogSkill[]
  /** Every configured source, with a display error when it failed. */
  readonly sources: readonly SkillMarketSource[]
}

/**
 * Install, enable, disable, and remove skills from configured market indexes.
 *
 * Installation verifies the declared SHA-256, rejects anything but a plain
 * file/directory tar.gz, validates `SKILL.md`, and only then swaps the
 * directory into the skills root; failures leave the previous copy untouched.
 */
export class SkillMarketService extends TypertRemoteService {
  static inject = ['storageDomain']

  static Config: z<Config> = z.object({
    indexes: z.array(z.string()).default([]),
    indexCacheSeconds: z.number().default(DEFAULT_INDEX_CACHE_SECONDS),
    fetchTimeoutMs: z.number().default(DEFAULT_FETCH_TIMEOUT_MS),
    maxIndexBytes: z.number().default(DEFAULT_MAX_INDEX_BYTES),
    maxPackageBytes: z.number().default(DEFAULT_MAX_PACKAGE_BYTES),
    installRoot: z.string().default(''),
  })

  private readonly roots: SkillRoots
  private readonly ready: Promise<Domain<typeof skillMarketDomain>>
  private readonly cache = new Map<string, IndexCacheEntry>()
  private readonly installing = new Map<string, Promise<SkillMarketMutationResult>>()

  /**
   * @param ctx - Host context providing durable domain storage.
   * @param config - Validated market configuration.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'skillMarket')
    const enabledRoot = config.installRoot || dshHomePath('skills')
    this.roots = {
      skills: enabledRoot,
      disabled: dshHomePath('skills-disabled'),
      backups: dshHomePath('skill-backups'),
    }
    this.ready = ctx.storageDomain.open(skillMarketDomain)
    ctx.effect(() => async () => {
      await (await this.ready).close()
    }, 'skill-market: domain close')
  }

  /**
   * Read the catalog merged with local install state.
   * @returns Entries, source health, and the install root.
   */
  @Remote('snapshot')
  async snapshot(): Promise<SkillMarketSnapshot> {
    return this.buildSnapshot(false)
  }

  /**
   * Re-read every index, ignoring the cache.
   * @returns Fresh entries, source health, and the install root.
   */
  @Remote('refresh')
  async refresh(): Promise<SkillMarketSnapshot> {
    this.cache.clear()
    return this.buildSnapshot(true)
  }

  /**
   * Install or upgrade one catalog skill.
   * @param request - Catalog name and optional pinned version.
   * @returns The installed version or a structured failure.
   */
  @Remote('installSkill')
  async installSkill(request: SkillMarketInstallRequest): Promise<SkillMarketMutationResult> {
    if (this.installing.has(request.name)) {
      return { ok: false, code: 'busy', message: `skill ${request.name} is already being installed` }
    }
    const task = this.runInstall(request)
    this.installing.set(request.name, task)
    try {
      return await task
    } finally {
      this.installing.delete(request.name)
    }
  }

  /**
   * Remove one installed skill and its record.
   * @param request - Installed skill name.
   * @returns Success or a structured failure.
   */
  @Remote('removeSkill')
  async removeSkill(request: SkillMarketNameRequest): Promise<SkillMarketMutationResult> {
    const table = (await this.ready).table('installed')
    if (!table.get(request.name)) {
      return { ok: false, code: 'not-installed', message: `skill ${request.name} is not installed` }
    }
    try {
      await removeSkillDirectory(this.roots, request.name)
    } catch (error) {
      return diskFailure(error)
    }
    await table.delete(request.name)
    return { ok: true, name: request.name }
  }

  /**
   * Move one installed skill between the enabled and disabled roots.
   * @param request - Installed name and desired state.
   * @returns Success or a structured failure.
   */
  @Remote('setEnabled')
  async setEnabled(request: SkillMarketSetEnabledRequest): Promise<SkillMarketMutationResult> {
    const table = (await this.ready).table('installed')
    const record = table.get(request.name)
    if (!record) {
      return { ok: false, code: 'not-installed', message: `skill ${request.name} is not installed` }
    }
    if (record.enabled === request.enabled) {
      return { ok: true, name: request.name, enabled: request.enabled }
    }
    try {
      if (request.enabled) await enableSkill(this.roots, request.name)
      else await disableSkill(this.roots, request.name)
    } catch (error) {
      return diskFailure(error)
    }
    await table.put(request.name, { ...record, enabled: request.enabled })
    return { ok: true, name: request.name, enabled: request.enabled }
  }

  /**
   * Add an index URL stored with the market data.
   * @param request - Absolute HTTPS index URL.
   * @returns Success or a structured failure.
   */
  @Remote('addIndex')
  async addIndex(request: SkillMarketIndexRequest): Promise<SkillMarketMutationResult> {
    let normalized: string
    try {
      normalized = validateMarketUrl(request.url, 'index url').href
    } catch (error) {
      return { ok: false, code: 'source-rejected', message: messageOf(error) }
    }
    const domain = await this.ready
    const current = domain.global.get().indexUrls
    if ((await this.configuredIndexes()).includes(normalized)) {
      return { ok: true, name: normalized }
    }
    await domain.global.set({ indexUrls: [...current, normalized] })
    this.cache.delete(normalized)
    return { ok: true, name: normalized }
  }

  /**
   * Remove an index URL added from the page.
   * @param request - Index URL to forget.
   * @returns Success or a structured failure.
   */
  @Remote('removeIndex')
  async removeIndex(request: SkillMarketIndexRequest): Promise<SkillMarketMutationResult> {
    const domain = await this.ready
    const current = domain.global.get().indexUrls
    const remaining = current.filter(url => url !== request.url)
    if (remaining.length === current.length) {
      return {
        ok: false,
        code: 'source-rejected',
        message: `index ${request.url} was not added from the Skills page and cannot be removed here`,
      }
    }
    await domain.global.set({ indexUrls: remaining })
    this.cache.delete(request.url)
    return { ok: true, name: request.url }
  }

  /**
   * Merge catalog rows with install records for the page payload.
   * @param force - Whether the caller already cleared the cache.
   * @returns Page payload.
   */
  private async buildSnapshot(force: boolean): Promise<SkillMarketSnapshot> {
    const loaded = await this.loadCatalog(force)
    const table = (await this.ready).table('installed')
    const entries = loaded.skills.map(skill => toEntry(skill, table.get(skill.name)))
    return {
      entries,
      sources: loaded.sources,
      installRoot: this.roots.skills,
      refreshedAt: Date.now(),
    }
  }

  /**
   * Fetch every configured source, merging cached rows when a source fails.
   * @param force - Ignore cached documents.
   * @returns Catalog rows and source health.
   */
  private async loadCatalog(force: boolean): Promise<CatalogLoad> {
    const sources: SkillMarketSource[] = []
    const byName = new Map<string, CatalogSkill>()
    for (const skill of BUILTIN_SKILLS) byName.set(skill.name, skill)
    for (const configured of await this.configuredIndexes()) {
      let url = configured
      let error: string | undefined
      try {
        url = validateMarketUrl(configured, 'index url').href
        const cached = this.cache.get(url)
        const fresh = cached !== undefined
          && Date.now() - cached.at < this.config.indexCacheSeconds * 1000
        if (!force && fresh) {
          for (const skill of cached.skills) byName.set(skill.name, skill)
        } else {
          const document = await downloadJson(url, {
            timeoutMs: this.config.fetchTimeoutMs,
            maxBytes: this.config.maxIndexBytes,
          })
          const skills = parseSkillIndex(document, url)
          this.cache.set(url, { at: Date.now(), skills })
          for (const skill of skills) byName.set(skill.name, skill)
        }
      } catch (failure) {
        error = messageOf(failure)
        const stale = this.cache.get(url)
        for (const skill of stale?.skills ?? []) byName.set(skill.name, skill)
      }
      sources.push(error === undefined ? { url } : { url, error })
    }
    return { skills: [...byName.values()], sources }
  }

  /**
   * @returns Configured index URLs followed by page-added URLs, deduplicated.
   */
  private async configuredIndexes(): Promise<string[]> {
    const domain = await this.ready
    return [...new Set([...this.config.indexes, ...domain.global.get().indexUrls])]
  }

  /**
   * Download, verify, and install one catalog entry.
   * @param request - Catalog name and optional pinned version.
   * @returns Installed version or a structured failure.
   */
  private async runInstall(request: SkillMarketInstallRequest): Promise<SkillMarketMutationResult> {
    const catalog = await this.loadCatalog(false)
    const skill = catalog.skills.find(candidate => candidate.name === request.name)
    if (!skill) {
      return { ok: false, code: 'unknown-skill', message: `no catalog entry named ${request.name}` }
    }
    if (request.version !== undefined && request.version !== skill.version) {
      return {
        ok: false,
        code: 'version-unavailable',
        message: `catalog only offers ${skill.name} ${skill.version}`,
      }
    }
    let bytes: Buffer | undefined
    if (skill.bundled === undefined) {
      try {
        bytes = await downloadBytes(skill.packageUrl, {
          timeoutMs: this.config.fetchTimeoutMs,
          maxBytes: this.config.maxPackageBytes,
        })
      } catch (error) {
        return { ok: false, code: 'download-failed', message: messageOf(error) }
      }
      if (sha256Hex(bytes) !== skill.sha256) {
        return { ok: false, code: 'integrity', message: `checksum mismatch for ${skill.name} ${skill.version}` }
      }
    }
    try {
      if (skill.bundled === undefined && bytes !== undefined) {
        await installSkillPackage(
          this.roots,
          skill.name,
          skill.version,
          bytes,
          this.config.maxPackageBytes * 3,
        )
      } else {
        await installBundledSkill(this.roots, skill.name, skill.version, skill.bundled ?? [])
      }
    } catch (error) {
      return {
        ok: false,
        code: isStructureFailure(error) ? 'structure' : 'disk',
        message: messageOf(error),
      }
    }
    const table = (await this.ready).table('installed')
    const previous = table.get(skill.name)
    await table.put(skill.name, {
      version: skill.version,
      checksum: skill.sha256,
      sourceUrl: skill.source,
      installedAt: Date.now(),
      enabled: true,
      ...(previous === undefined ? {} : { previousVersion: previous.version }),
    })
    return { ok: true, name: skill.name, version: skill.version }
  }
}

/**
 * Merge one catalog row with its install record.
 * @param skill - Validated catalog row.
 * @param record - Install record, when present.
 * @returns Page entry.
 */
function toEntry(skill: CatalogSkill, record: InstalledSkill | undefined): SkillMarketEntry {
  return {
    name: skill.name,
    version: skill.version,
    title: skill.title,
    description: skill.description,
    category: skill.category,
    tags: skill.tags,
    ...(skill.author === undefined ? {} : { author: skill.author }),
    license: skill.license,
    ...(skill.homepage === undefined ? {} : { homepage: skill.homepage }),
    ...(skill.bytes === undefined ? {} : { bytes: skill.bytes }),
    sha256: skill.sha256,
    packageUrl: skill.packageUrl,
    ...(skill.permissions === undefined ? {} : { permissions: skill.permissions }),
    ...(record === undefined ? {} : { installedVersion: record.version, enabled: record.enabled }),
    updateAvailable: record !== undefined && isNewerVersion(skill.version, record.version),
  }
}

/**
 * @param error - Filesystem failure.
 * @returns The market's disk failure result.
 */
function diskFailure(error: unknown): SkillMarketMutationResult {
  return { ok: false, code: 'disk', message: messageOf(error) }
}

/**
 * @param error - Thrown value.
 * @returns A display-safe message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export default SkillMarketService
