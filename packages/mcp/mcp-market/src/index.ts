/**
 * MCP market Host service behind `ctx.remote.mcpMarket`. It reads configured
 * index documents, persists install records, and mounts enabled servers through
 * `mcp-client` at runtime — adding or removing a server never rewrites
 * `cordis.yml`.
 * @module @deepseek-ai/dsh-mcp-market
 */

import type { Context, Fiber } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import * as mcpClient from '@deepseek-ai/dsh-mcp-client'
import type { StdioConfig, StreamableHttpConfig } from '@deepseek-ai/dsh-mcp-client'
import { parseMcpIndex, validateMarketUrl, type CatalogServer } from './catalog.ts'
import { BUILTIN_MCP_SERVERS } from './builtin.ts'
import { downloadJson } from './download.ts'
import { mcpMarketDomain, type InstalledMcpServer } from './storage.ts'
import type {
  McpMarketEntry,
  McpMarketIdRequest,
  McpMarketIndexRequest,
  McpMarketMutationResult,
  McpMarketSetEnabledRequest,
  McpMarketSnapshot,
  McpMarketSource,
} from './types.ts'

export type * from './types.ts'
export { mcpMarketDomain } from './storage.ts'
export type { InstalledMcpServer } from './storage.ts'
export { parseMcpIndex, validateMarketUrl, McpIndexError } from './catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** MCP market catalog, install records, and mounted servers. */
    mcpMarket: McpMarketService
  }
}

/** Default market index cache lifetime. */
const DEFAULT_INDEX_CACHE_SECONDS = 300

/** Default per-request timeout for index reads. */
const DEFAULT_FETCH_TIMEOUT_MS = 20_000

/** Default ceiling for one index document. */
const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024

/** Configuration for the MCP market. */
export interface Config {
  /** Index URLs read on startup; page-added URLs are stored separately. */
  indexes: string[]
  /** Seconds a successfully fetched index stays cached. */
  indexCacheSeconds: number
  /** Timeout for index requests, in milliseconds. */
  fetchTimeoutMs: number
  /** Maximum bytes for one index document. */
  maxIndexBytes: number
}

/** Cached index document. */
interface IndexCacheEntry {
  /** Epoch milliseconds of the successful fetch. */
  readonly at: number
  /** Parsed rows from this source. */
  readonly servers: readonly CatalogServer[]
}

/** Loaded catalog plus per-source health. */
interface CatalogLoad {
  /** Deduplicated catalog rows in source order. */
  readonly servers: readonly CatalogServer[]
  /** Every configured source, with a display error when it failed. */
  readonly sources: readonly McpMarketSource[]
}

/**
 * Install, mount, unmount, and remove MCP servers from configured indexes.
 *
 * An install is a durable record plus a runtime `mcp-client` fiber. Unmounting
 * and removal dispose that fiber, which unregisters the server's tools; the
 * index remains the only source of connection definitions.
 */
export class McpMarketService extends TypertRemoteService {
  static inject = ['storageDomain']

  static Config: z<Config> = z.object({
    indexes: z.array(z.string()).default([]),
    indexCacheSeconds: z.number().default(DEFAULT_INDEX_CACHE_SECONDS),
    fetchTimeoutMs: z.number().default(DEFAULT_FETCH_TIMEOUT_MS),
    maxIndexBytes: z.number().default(DEFAULT_MAX_INDEX_BYTES),
  })

  private readonly ready: Promise<Domain<typeof mcpMarketDomain>>
  private readonly cache = new Map<string, IndexCacheEntry>()
  private readonly mounts = new Map<string, Fiber>()
  private readonly mountErrors = new Map<string, string>()
  private readonly pending = new Set<string>()

  /**
   * @param ctx - Host context providing durable domain storage.
   * @param config - Validated market configuration.
   */
  constructor(private readonly host: Context, public config: Config) {
    super(host, 'mcpMarket')
    this.ready = host.storageDomain.open(mcpMarketDomain)
    host.effect(() => async () => {
      for (const fiber of this.mounts.values()) await fiber.dispose()
      this.mounts.clear()
      await (await this.ready).close()
    }, 'mcp-market: close')
    void this.restore()
  }

  /**
   * Read the catalog merged with local install state.
   * @returns Entries and source health.
   */
  @Remote('snapshot')
  async snapshot(): Promise<McpMarketSnapshot> {
    return this.buildSnapshot(false)
  }

  /**
   * Re-read every index, ignoring the cache.
   * @returns Fresh entries and source health.
   */
  @Remote('refresh')
  async refresh(): Promise<McpMarketSnapshot> {
    this.cache.clear()
    return this.buildSnapshot(true)
  }

  /**
   * Install one catalog server and mount it.
   * @param request - Catalog id.
   * @returns Success with the mount state, or a structured failure.
   */
  @Remote('installServer')
  async installServer(request: McpMarketIdRequest): Promise<McpMarketMutationResult> {
    if (this.pending.has(request.id)) {
      return { ok: false, code: 'busy', message: `server ${request.id} is already changing state` }
    }
    const loaded = await this.loadCatalog(false)
    const server = loaded.servers.find(candidate => candidate.id === request.id)
    if (!server) {
      return { ok: false, code: 'unknown-server', message: `no catalog entry with id ${request.id}` }
    }
    this.pending.add(request.id)
    try {
      const table = (await this.ready).table('installed')
      const record: InstalledMcpServer = {
        id: server.id,
        title: server.title,
        sourceUrl: server.source,
        server: server.server,
        installedAt: Date.now(),
        enabled: true,
      }
      await table.put(record.id, record)
      try {
        await this.mount(record)
      } catch (error) {
        await table.put(record.id, { ...record, enabled: false })
        return { ok: false, code: 'startup-failed', message: messageOf(error) }
      }
      return { ok: true, id: record.id, enabled: true }
    } finally {
      this.pending.delete(request.id)
    }
  }

  /**
   * Remove one installed server and dispose its mount.
   * @param request - Installed server id.
   * @returns Success or a structured failure.
   */
  @Remote('removeServer')
  async removeServer(request: McpMarketIdRequest): Promise<McpMarketMutationResult> {
    const table = (await this.ready).table('installed')
    if (!table.get(request.id)) {
      return { ok: false, code: 'not-installed', message: `server ${request.id} is not installed` }
    }
    this.pending.add(request.id)
    try {
      await this.unmount(request.id)
      await table.delete(request.id)
      return { ok: true, id: request.id }
    } finally {
      this.pending.delete(request.id)
    }
  }

  /**
   * Mount or unmount one installed server.
   * @param request - Installed id and desired state.
   * @returns Success with the new state, or a structured failure.
   */
  @Remote('setEnabled')
  async setEnabled(request: McpMarketSetEnabledRequest): Promise<McpMarketMutationResult> {
    const table = (await this.ready).table('installed')
    const record = table.get(request.id)
    if (!record) {
      return { ok: false, code: 'not-installed', message: `server ${request.id} is not installed` }
    }
    if (this.pending.has(request.id)) {
      return { ok: false, code: 'busy', message: `server ${request.id} is already changing state` }
    }
    this.pending.add(request.id)
    try {
      if (request.enabled) {
        try {
          await this.mount(record)
        } catch (error) {
          await table.put(request.id, { ...record, enabled: false })
          return { ok: false, code: 'startup-failed', message: messageOf(error) }
        }
      } else {
        await this.unmount(request.id)
      }
      await table.put(request.id, { ...record, enabled: request.enabled })
      return { ok: true, id: request.id, enabled: request.enabled }
    } finally {
      this.pending.delete(request.id)
    }
  }

  /**
   * Add an index URL stored with the market data.
   * @param request - Absolute HTTPS index URL.
   * @returns Success or a structured failure.
   */
  @Remote('addIndex')
  async addIndex(request: McpMarketIndexRequest): Promise<McpMarketMutationResult> {
    let normalized: string
    try {
      normalized = validateMarketUrl(request.url, 'index url').href
    } catch (error) {
      return { ok: false, code: 'source-rejected', message: messageOf(error) }
    }
    const domain = await this.ready
    const current = domain.global.get().indexUrls
    if ((await this.configuredIndexes()).includes(normalized)) {
      return { ok: true, id: normalized }
    }
    await domain.global.set({ indexUrls: [...current, normalized] })
    this.cache.delete(normalized)
    return { ok: true, id: normalized }
  }

  /**
   * Remove an index URL added from the page.
   * @param request - Index URL to forget.
   * @returns Success or a structured failure.
   */
  @Remote('removeIndex')
  async removeIndex(request: McpMarketIndexRequest): Promise<McpMarketMutationResult> {
    const domain = await this.ready
    const current = domain.global.get().indexUrls
    const remaining = current.filter(url => url !== request.url)
    if (remaining.length === current.length) {
      return {
        ok: false,
        code: 'source-rejected',
        message: `index ${request.url} was not added from the MCP page and cannot be removed here`,
      }
    }
    await domain.global.set({ indexUrls: remaining })
    this.cache.delete(request.url)
    return { ok: true, id: request.url }
  }

  /**
   * Mount every enabled install record after startup.
   * @returns Resolves after each record has been attempted.
   */
  private async restore(): Promise<void> {
    const table = (await this.ready).table('installed')
    for (const [, record] of table.entries()) {
      if (!record.enabled) continue
      try {
        await this.mount(record)
      } catch (error) {
        this.mountErrors.set(record.id, messageOf(error))
      }
    }
  }

  /**
   * Start one `mcp-client` fiber and wait for its activation.
   * @param record - Installed server record.
   * @returns Resolves once the server's tools are registered.
   */
  private async mount(record: InstalledMcpServer): Promise<void> {
    if (this.mounts.has(record.id)) return
    const fiber = this.host.plugin(mcpClient, toClientConfig(record))
    try {
      await fiber
    } catch (error) {
      await fiber.dispose()
      throw error
    }
    this.mounts.set(record.id, fiber)
    this.mountErrors.delete(record.id)
  }

  /**
   * Dispose one mounted server's fiber.
   * @param id - Installed server id.
   * @returns Resolves after the fiber is disposed.
   */
  private async unmount(id: string): Promise<void> {
    const fiber = this.mounts.get(id)
    if (!fiber) return
    this.mounts.delete(id)
    this.mountErrors.delete(id)
    await fiber.dispose()
  }

  /**
   * Merge catalog rows with install records for the page payload.
   * @param force - Whether the caller already cleared the cache.
   * @returns Page payload.
   */
  private async buildSnapshot(force: boolean): Promise<McpMarketSnapshot> {
    const loaded = await this.loadCatalog(force)
    const table = (await this.ready).table('installed')
    const entries = loaded.servers.map(server => toEntry(server, table.get(server.id), this.mountErrors.get(server.id)))
    for (const [, record] of table.entries()) {
      if (loaded.servers.some(server => server.id === record.id)) continue
      const startupError = this.mountErrors.get(record.id)
      entries.push({
        id: record.id,
        title: record.title,
        description: '',
        category: 'other',
        tags: [],
        server: record.server,
        installed: true,
        enabled: record.enabled,
        installedAt: record.installedAt,
        ...(startupError === undefined ? {} : { startupError }),
      })
    }
    return { entries, sources: loaded.sources, refreshedAt: Date.now() }
  }

  /**
   * Fetch every configured source, merging cached rows when a source fails.
   * @param force - Ignore cached documents.
   * @returns Catalog rows and source health.
   */
  private async loadCatalog(force: boolean): Promise<CatalogLoad> {
    const sources: McpMarketSource[] = []
    const byId = new Map<string, CatalogServer>()
    for (const server of BUILTIN_MCP_SERVERS) byId.set(server.id, server)
    for (const configured of await this.configuredIndexes()) {
      let url = configured
      let error: string | undefined
      try {
        url = validateMarketUrl(configured, 'index url').href
        const cached = this.cache.get(url)
        const fresh = cached !== undefined
          && Date.now() - cached.at < this.config.indexCacheSeconds * 1000
        if (!force && fresh) {
          for (const server of cached.servers) byId.set(server.id, server)
        } else {
          const document = await downloadJson(url, {
            timeoutMs: this.config.fetchTimeoutMs,
            maxBytes: this.config.maxIndexBytes,
          })
          const servers = parseMcpIndex(document, url)
          this.cache.set(url, { at: Date.now(), servers })
          for (const server of servers) byId.set(server.id, server)
        }
      } catch (failure) {
        error = messageOf(failure)
        const stale = this.cache.get(url)
        for (const server of stale?.servers ?? []) byId.set(server.id, server)
      }
      sources.push(error === undefined ? { url } : { url, error })
    }
    return { servers: [...byId.values()], sources }
  }

  /**
   * @returns Configured index URLs followed by page-added URLs, deduplicated.
   */
  private async configuredIndexes(): Promise<string[]> {
    const domain = await this.ready
    return [...new Set([...this.config.indexes, ...domain.global.get().indexUrls])]
  }
}

/**
 * Merge one catalog row with its install record and last mount failure.
 * @param server - Validated catalog row.
 * @param record - Install record, when present.
 * @param startupError - Why the last activation failed, when it did.
 * @returns Page entry.
 */
function toEntry(
  server: CatalogServer,
  record: InstalledMcpServer | undefined,
  startupError: string | undefined,
): McpMarketEntry {
  return {
    id: server.id,
    title: server.title,
    description: server.description,
    category: server.category,
    tags: server.tags,
    ...(server.author === undefined ? {} : { author: server.author }),
    ...(server.homepage === undefined ? {} : { homepage: server.homepage }),
    server: server.server,
    installed: record !== undefined,
    ...(record === undefined ? {} : { enabled: record.enabled, installedAt: record.installedAt }),
    ...(startupError === undefined ? {} : { startupError }),
  }
}

/**
 * Convert a stored definition into the `mcp-client` config shape.
 * @param record - Installed server record.
 * @returns Transport-specific client configuration with defaults filled in.
 * @throws Error when the stored definition lacks its transport fields.
 */
function toClientConfig(record: InstalledMcpServer): StdioConfig | StreamableHttpConfig {
  const definition = record.server
  if (definition.transport === 'stdio') {
    if (!definition.command) throw new Error(`server ${record.id} has no command`)
    return {
      transport: 'stdio',
      serverName: record.id,
      command: definition.command,
      args: [...(definition.args ?? [])],
      env: { ...(definition.env ?? {}) },
      cwd: definition.cwd ?? '',
      toolCallTimeoutMs: definition.toolCallTimeoutMs ?? 60_000,
      failOnStartupError: true,
    }
  }
  if (!definition.url) throw new Error(`server ${record.id} has no url`)
  return {
    transport: 'streamable-http',
    serverName: record.id,
    url: definition.url,
    headers: { ...(definition.headers ?? {}) },
    toolCallTimeoutMs: definition.toolCallTimeoutMs ?? 60_000,
    failOnStartupError: true,
  }
}

/**
 * @param error - Thrown value.
 * @returns A display-safe message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export default McpMarketService
