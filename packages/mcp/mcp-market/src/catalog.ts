/**
 * MCP market index parsing and URL validation. The parser is the security gate
 * between an index document and the runtime: transport, ids, executables, and
 * endpoints are rejected here before anything is stored or mounted.
 * @module @deepseek-ai/dsh-mcp-market/src/catalog
 */

import { z } from 'zod'
import type { McpMarketCategory, McpMarketServerDefinition } from './types.ts'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** Categories an index row may declare; rows without one fall back to `other`. */
const CATEGORIES: readonly McpMarketCategory[] = [
  'dev',
  'browser',
  'data',
  'search',
  'office',
  'cloud',
  'design',
  'business',
  'ai',
  'security',
  'other',
]

const localizedText = z.union([
  z.string(),
  z.object({ zh: z.string().optional(), en: z.string().optional() }),
])

const serverSchema = z.object({
  transport: z.enum(['stdio', 'streamable-http']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  toolCallTimeoutMs: z.number().int().positive().optional(),
})

const entrySchema = z.object({
  id: z.string(),
  title: localizedText,
  description: localizedText,
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  author: z.string().optional(),
  homepage: z.string().optional(),
  server: serverSchema,
})

const documentSchema = z.object({
  servers: z.array(z.unknown()),
})

/** One validated catalog row, before local install state is merged in. */
export interface CatalogServer {
  /** Stable id and MCP `serverName`. */
  readonly id: string
  /** Display title. */
  readonly title: string
  /** Display description. */
  readonly description: string
  /** Fixed category. */
  readonly category: McpMarketCategory
  /** Free-form tags. */
  readonly tags: readonly string[]
  /** Publisher name. */
  readonly author?: string | undefined
  /** Project or documentation URL. */
  readonly homepage?: string | undefined
  /** Validated connection definition. */
  readonly server: McpMarketServerDefinition
  /** Index URL this row came from. */
  readonly source: string
}

/** A rejected index document or entry, carrying a display-ready reason. */
export class McpIndexError extends Error {
  /**
   * @param message - Why the document or entry was rejected.
   */
  constructor(message: string) {
    super(message)
    this.name = 'McpIndexError'
  }
}

/**
 * Pick display text from either a plain string or a `{ zh, en }` object.
 * @param value - Index-provided text.
 * @returns Chinese text when present, otherwise English or an empty string.
 */
function resolveText(value: z.infer<typeof localizedText>): string {
  if (typeof value === 'string') return value
  return value.zh ?? value.en ?? ''
}

/**
 * Validate an index or endpoint URL. Only HTTPS is accepted, except for
 * loopback HTTP used by local servers; embedded credentials are rejected.
 * @param value - Absolute URL from configuration or an index document.
 * @param label - Field name used in the rejection message.
 * @returns The parsed URL.
 * @throws McpIndexError when the URL is not an allowed absolute address.
 */
export function validateMarketUrl(value: string, label: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new McpIndexError(`${label} is not a valid absolute URL: ${value}`)
  }
  if (url.username || url.password) {
    throw new McpIndexError(`${label} must not embed credentials: ${value}`)
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new McpIndexError(`${label} must use HTTPS (HTTP is allowed only for loopback): ${value}`)
  }
  return url
}

/**
 * Parse one index document into validated catalog rows.
 * @param document - Parsed JSON value fetched from an index source.
 * @param source - Index URL, recorded on every row.
 * @returns Validated servers; malformed entries are rejected with McpIndexError.
 */
export function parseMcpIndex(document: unknown, source: string): CatalogServer[] {
  const root = documentSchema.safeParse(document)
  if (!root.success) {
    throw new McpIndexError(`index ${source} has no "servers" array`)
  }
  const servers: CatalogServer[] = []
  const seen = new Set<string>()
  for (const [index, raw] of root.data.servers.entries()) {
    const parsed = entrySchema.safeParse(raw)
    if (!parsed.success) {
      throw new McpIndexError(`index ${source} server #${index} is malformed: ${parsed.error.issues[0]?.message ?? 'invalid'}`)
    }
    const entry = parsed.data
    if (!ID_PATTERN.test(entry.id)) {
      throw new McpIndexError(`index ${source} server #${index} has an unsafe id: ${entry.id}`)
    }
    if (seen.has(entry.id)) {
      throw new McpIndexError(`index ${source} repeats server id ${entry.id}`)
    }
    seen.add(entry.id)
    if (entry.homepage !== undefined) {
      validateMarketUrl(entry.homepage, `homepage of ${entry.id}`)
    }
    const category = (entry.category ?? 'other') as McpMarketCategory
    if (!CATEGORIES.includes(category)) {
      throw new McpIndexError(`index ${source} server ${entry.id} has an unknown category: ${entry.category}`)
    }
    const server = resolveServer(entry.server, entry.id, source)
    servers.push({
      id: entry.id,
      title: resolveText(entry.title) || entry.id,
      description: resolveText(entry.description),
      category,
      tags: entry.tags ?? [],
      author: entry.author,
      homepage: entry.homepage,
      server,
      source,
    })
  }
  return servers
}

/**
 * Validate the transport-specific part of one entry.
 * @param raw - Parsed `server` object.
 * @param id - Server id used in rejection messages.
 * @param source - Index URL used in rejection messages.
 * @returns The connection definition, without empty optional fields.
 * @throws McpIndexError when the required transport fields are missing.
 */
function resolveServer(
  raw: z.infer<typeof serverSchema>,
  id: string,
  source: string,
): McpMarketServerDefinition {
  if (raw.transport === 'stdio') {
    if (raw.command === undefined || !raw.command.trim()) {
      throw new McpIndexError(`index ${source} server ${id} declares no command`)
    }
    return {
      transport: 'stdio',
      command: raw.command,
      args: raw.args ?? [],
      env: raw.env ?? {},
      cwd: raw.cwd ?? '',
      ...(raw.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: raw.toolCallTimeoutMs }),
    }
  }
  if (raw.url === undefined) {
    throw new McpIndexError(`index ${source} server ${id} declares no url`)
  }
  const endpoint = validateMarketUrl(raw.url, `endpoint of ${id}`)
  return {
    transport: 'streamable-http',
    url: endpoint.href,
    headers: raw.headers ?? {},
    ...(raw.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: raw.toolCallTimeoutMs }),
  }
}
