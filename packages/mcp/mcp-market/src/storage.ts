/**
 * Durable records for the MCP market. The table is authoritative for which
 * servers the market installed and whether they are mounted; the index is only
 * a catalog and may disappear without changing local install state.
 * @module @deepseek-ai/dsh-mcp-market/src/storage
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { McpMarketServerDefinition } from './types.ts'

/** One installed MCP server record. */
export interface InstalledMcpServer {
  /** Catalog id and MCP `serverName`. */
  readonly id: string
  /** Display title captured at install time. */
  readonly title: string
  /** Index URL the entry came from. */
  readonly sourceUrl: string
  /** Connection definition used to mount the server. */
  readonly server: McpMarketServerDefinition
  /** Epoch milliseconds of installation. */
  readonly installedAt: number
  /** Whether the server is currently mounted. */
  readonly enabled: boolean
}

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

const installedServerSchema = z.object({
  id: z.string(),
  title: z.string(),
  sourceUrl: z.string(),
  server: serverSchema,
  installedAt: z.number().int(),
  enabled: z.boolean(),
})

/** Market-wide settings that are not deployment configuration. */
export interface McpMarketGlobal {
  /** Index URLs added from the page. */
  readonly indexUrls: readonly string[]
}

/** Domain holding installed server records and page-added index URLs. */
export const mcpMarketDomain = defineDomain({
  name: 'mcp_market',
  version: 1,
  global: {
    schema: z.object({ indexUrls: z.array(z.string()) }),
    initial: { indexUrls: [] },
  },
  tables: {
    installed: domainTable<string, InstalledMcpServer>(installedServerSchema),
  },
})
