/**
 * Wire types shared by the skill-market service and the Skills page.
 * Everything here is plain JSON so the same values cross the remote boundary
 * unchanged.
 * @module @deepseek-ai/dsh-skill-market/src/types
 */

/** Fixed skill categories; the market index may only use these values. */
export type SkillMarketCategory =
  | 'writing'
  | 'coding'
  | 'data'
  | 'office'
  | 'marketing'
  | 'design'
  | 'research'
  | 'life'
  | 'other'

/** Capabilities a skill declares. Shown to the user before installation. */
export interface SkillMarketPermissions {
  /** Whether the skill asks for network access. */
  readonly network?: boolean | undefined
  /** Path scopes the skill claims to read. */
  readonly reads?: readonly string[] | undefined
  /** Path scopes the skill claims to write. */
  readonly writes?: readonly string[] | undefined
}

/** One catalog row after merging the index document with local install state. */
export interface SkillMarketEntry {
  /** Skill directory name; also the install target under the skills root. */
  readonly name: string
  /** Latest version published in the index. */
  readonly version: string
  /** Localized display title supplied by the index. */
  readonly title: string
  /** Localized description supplied by the index. */
  readonly description: string
  /** Fixed category. */
  readonly category: SkillMarketCategory
  /** Free-form tags used by local filtering. */
  readonly tags: readonly string[]
  /** Publisher name. */
  readonly author?: string
  /** License identifier shown in the install confirmation. */
  readonly license: string
  /** Project or documentation URL. */
  readonly homepage?: string
  /** Package size in bytes when the index declares it. */
  readonly bytes?: number
  /** Lowercase SHA-256 of the package bytes; required for installation. */
  readonly sha256: string
  /** Absolute package URL. */
  readonly packageUrl: string
  /** Declared permissions, if any. */
  readonly permissions?: SkillMarketPermissions
  /** Version currently on disk, when installed. */
  readonly installedVersion?: string
  /** Whether the installed copy is enabled. */
  readonly enabled?: boolean
  /** Whether the installed version is older than the indexed version. */
  readonly updateAvailable: boolean
}

/** One configured index source and its last fetch error, if any. */
export interface SkillMarketSource {
  /** Index URL. */
  readonly url: string
  /** Human-readable fetch or parse failure for this source. */
  readonly error?: string
}

/** Full page payload: catalog, source health, and the install root. */
export interface SkillMarketSnapshot {
  /** Every catalog entry, installed or not. */
  readonly entries: readonly SkillMarketEntry[]
  /** Configured index sources and their health. */
  readonly sources: readonly SkillMarketSource[]
  /** Absolute directory where enabled skills live. */
  readonly installRoot: string
  /** Epoch milliseconds of the last successful catalog read. */
  readonly refreshedAt: number
}

/** Request body for installing or upgrading one skill. */
export interface SkillMarketInstallRequest {
  /** Catalog name. */
  readonly name: string
  /** Version to install; defaults to the indexed version. */
  readonly version?: string
}

/** Request body addressing one installed skill. */
export interface SkillMarketNameRequest {
  /** Installed skill name. */
  readonly name: string
}

/** Request body for enabling or disabling one installed skill. */
export interface SkillMarketSetEnabledRequest {
  /** Installed skill name. */
  readonly name: string
  /** Desired visibility for the skill loader. */
  readonly enabled: boolean
}

/** Request body for adding or removing an index source. */
export interface SkillMarketIndexRequest {
  /** Absolute index URL. */
  readonly url: string
}

/** Machine-readable failure classes returned to the page. */
export type SkillMarketErrorCode =
  | 'unknown-skill'
  | 'version-unavailable'
  | 'source-rejected'
  | 'download-failed'
  | 'integrity'
  | 'structure'
  | 'disk'
  | 'busy'
  | 'invalid-index'
  | 'not-installed'

/** Successful install, enable, or removal. */
export interface SkillMarketSuccess {
  /** Discriminant for the mutation result. */
  readonly ok: true
  /** Skill the mutation addressed. */
  readonly name: string
  /** Version now on disk, when the mutation installed one. */
  readonly version?: string
  /** Current enabled state after the mutation. */
  readonly enabled?: boolean
}

/** Failed install, enable, or removal. */
export interface SkillMarketFailure {
  /** Discriminant for the mutation result. */
  readonly ok: false
  /** Stable failure class for UI copy selection. */
  readonly code: SkillMarketErrorCode
  /** Human-readable failure detail, safe to display. */
  readonly message: string
}

/** Result of a mutating market operation. */
export type SkillMarketMutationResult = SkillMarketSuccess | SkillMarketFailure
