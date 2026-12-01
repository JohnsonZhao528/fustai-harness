/**
 * Wire types shared by the MCP market service and the MCP page. Everything
 * here is plain JSON so the same values cross the remote boundary unchanged.
 * @module @deepseek-ai/dsh-mcp-market/src/types
 */

/** Transports an index entry may declare. */
export type McpMarketTransport = 'stdio' | 'streamable-http'

/** Fixed MCP server categories; the market index may only use these values. */
export type McpMarketCategory =
  | 'dev'
  | 'browser'
  | 'data'
  | 'search'
  | 'office'
  | 'cloud'
  | 'design'
  | 'business'
  | 'ai'
  | 'security'
  | 'other'

/** Connection definition carried by an index entry and stored on install. */
export interface McpMarketServerDefinition {
  /** Transport this server is reached through. */
  readonly transport: McpMarketTransport
  /** Executable for stdio servers. */
  readonly command?: string | undefined
  /** Arguments passed directly, without shell interpolation. */
  readonly args?: readonly string[] | undefined
  /** Extra environment variables for the child process. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Working directory for the child process. */
  readonly cwd?: string | undefined
  /** Endpoint for streamable-http servers. */
  readonly url?: string | undefined
  /** Additional headers for streamable-http requests. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** Timeout per tool call in milliseconds. */
  readonly toolCallTimeoutMs?: number | undefined
}

/** One catalog row after merging the index document with local install state. */
export interface McpMarketEntry {
  /** Stable id; also the MCP `serverName` used in model-facing tool names. */
  readonly id: string
  /** Localized display title supplied by the index. */
  readonly title: string
  /** Localized description supplied by the index. */
  readonly description: string
  /** Fixed category used by the page filter. */
  readonly category: McpMarketCategory
  /** Free-form tags used by local filtering. */
  readonly tags: readonly string[]
  /** Publisher name. */
  readonly author?: string
  /** Project or documentation URL. */
  readonly homepage?: string
  /** Connection definition the Host mounts through mcp-client. */
  readonly server: McpMarketServerDefinition
  /** Whether this server has an install record. */
  readonly installed: boolean
  /** Whether the installed server is mounted. */
  readonly enabled?: boolean
  /** Epoch milliseconds of installation. */
  readonly installedAt?: number
  /** Why the last activation attempt failed, when the server is installed but not mounted. */
  readonly startupError?: string
}

/** One configured index source and its last fetch error, if any. */
export interface McpMarketSource {
  /** Index URL. */
  readonly url: string
  /** Human-readable fetch or parse failure for this source. */
  readonly error?: string
}

/** Full page payload: catalog, source health, and the refresh time. */
export interface McpMarketSnapshot {
  /** Every catalog entry, installed or not. */
  readonly entries: readonly McpMarketEntry[]
  /** Configured index sources and their health. */
  readonly sources: readonly McpMarketSource[]
  /** Epoch milliseconds of the last successful catalog read. */
  readonly refreshedAt: number
}

/** Request body addressing one MCP server. */
export interface McpMarketIdRequest {
  /** Catalog id. */
  readonly id: string
}

/** Request body for mounting or unmounting one installed server. */
export interface McpMarketSetEnabledRequest {
  /** Installed server id. */
  readonly id: string
  /** Desired mount state. */
  readonly enabled: boolean
}

/** Request body for adding or removing an index source. */
export interface McpMarketIndexRequest {
  /** Absolute index URL. */
  readonly url: string
}

/** Machine-readable failure classes returned to the page. */
export type McpMarketErrorCode =
  | 'unknown-server'
  | 'invalid-index'
  | 'source-rejected'
  | 'download-failed'
  | 'not-installed'
  | 'startup-failed'
  | 'busy'
  | 'disk'

/** Successful install, enable, or removal. */
export interface McpMarketSuccess {
  /** Discriminant for the mutation result. */
  readonly ok: true
  /** Server the mutation addressed. */
  readonly id: string
  /** Current mount state after the mutation. */
  readonly enabled?: boolean
}

/** Failed install, enable, or removal. */
export interface McpMarketFailure {
  /** Discriminant for the mutation result. */
  readonly ok: false
  /** Stable failure class for UI copy selection. */
  readonly code: McpMarketErrorCode
  /** Human-readable failure detail, safe to display. */
  readonly message: string
}

/** Result of a mutating market operation. */
export type McpMarketMutationResult = McpMarketSuccess | McpMarketFailure
