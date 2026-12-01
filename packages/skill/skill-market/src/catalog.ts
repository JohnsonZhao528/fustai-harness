/**
 * Skill market index parsing and URL validation. The parser is the security
 * gate between an index document and the installer: names, versions, package
 * URLs, and checksums are rejected here before any byte is downloaded.
 * @module @deepseek-ai/dsh-skill-market/src/catalog
 */

import { z } from 'zod'
import semver from 'semver'
import type { SkillMarketCategory, SkillMarketPermissions } from './types.ts'
import type { BundledSkillFile } from './installer.ts'

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/

const localizedText = z.union([
  z.string(),
  z.object({ zh: z.string().optional(), en: z.string().optional() }),
])

const permissionsSchema = z.object({
  network: z.boolean().optional(),
  reads: z.array(z.string()).optional(),
  writes: z.array(z.string()).optional(),
})

const packageSchema = z.object({
  url: z.string(),
  sha256: z.string(),
  bytes: z.number().int().positive().optional(),
})

const entrySchema = z.object({
  name: z.string(),
  version: z.string(),
  title: localizedText,
  description: localizedText,
  category: z.string(),
  tags: z.array(z.string()).optional(),
  author: z.string().optional(),
  license: z.string(),
  homepage: z.string().optional(),
  package: packageSchema,
  permissions: permissionsSchema.optional(),
})

const documentSchema = z.object({
  skills: z.array(z.unknown()),
})

/** One validated catalog row, before local install state is merged in. */
export interface CatalogSkill {
  /** Skill directory name. */
  readonly name: string
  /** Published version. */
  readonly version: string
  /** Display title. */
  readonly title: string
  /** Display description. */
  readonly description: string
  /** Fixed category. */
  readonly category: SkillMarketCategory
  /** Free-form tags. */
  readonly tags: readonly string[]
  /** Publisher name. */
  readonly author?: string | undefined
  /** License identifier. */
  readonly license: string
  /** Project or documentation URL. */
  readonly homepage?: string | undefined
  /** Declared package size. */
  readonly bytes?: number | undefined
  /** Lowercase SHA-256 of the package bytes. */
  readonly sha256: string
  /** Absolute package URL. */
  readonly packageUrl: string
  /** Declared permissions. */
  readonly permissions?: SkillMarketPermissions | undefined
  /** Index URL this row came from. */
  readonly source: string
  /** Files that ship with the market; such a row installs without downloading. */
  readonly bundled?: readonly BundledSkillFile[] | undefined
}

/** A rejected index document or entry, carrying a display-ready reason. */
export class SkillIndexError extends Error {
  /**
   * @param message - Why the document or entry was rejected.
   */
  constructor(message: string) {
    super(message)
    this.name = 'SkillIndexError'
  }
}

const CATEGORIES: readonly SkillMarketCategory[] = [
  'writing',
  'coding',
  'data',
  'office',
  'marketing',
  'design',
  'research',
  'life',
  'other',
]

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
 * Validate an index or package URL. Only HTTPS is accepted, except for
 * loopback HTTP used by local mirrors; embedded credentials are rejected.
 * @param value - Absolute URL from configuration or an index document.
 * @param label - Field name used in the rejection message.
 * @returns The parsed URL.
 * @throws SkillIndexError when the URL is not an allowed absolute address.
 */
export function validateMarketUrl(value: string, label: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new SkillIndexError(`${label} is not a valid absolute URL: ${value}`)
  }
  if (url.username || url.password) {
    throw new SkillIndexError(`${label} must not embed credentials: ${value}`)
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new SkillIndexError(`${label} must use HTTPS (HTTP is allowed only for loopback): ${value}`)
  }
  return url
}

/**
 * Parse one index document into validated catalog rows.
 * @param document - Parsed JSON value fetched from an index source.
 * @param source - Index URL, recorded on every row.
 * @returns Validated skills; malformed entries are rejected with SkillIndexError.
 */
export function parseSkillIndex(document: unknown, source: string): CatalogSkill[] {
  const root = documentSchema.safeParse(document)
  if (!root.success) {
    throw new SkillIndexError(`index ${source} has no "skills" array`)
  }
  const skills: CatalogSkill[] = []
  for (const [index, raw] of root.data.skills.entries()) {
    const parsed = entrySchema.safeParse(raw)
    if (!parsed.success) {
      throw new SkillIndexError(`index ${source} skill #${index} is malformed: ${parsed.error.issues[0]?.message ?? 'invalid'}`)
    }
    const entry = parsed.data
    if (!NAME_PATTERN.test(entry.name) || entry.name.includes('..')) {
      throw new SkillIndexError(`index ${source} skill #${index} has an unsafe name: ${entry.name}`)
    }
    if (!semver.valid(entry.version)) {
      throw new SkillIndexError(`index ${source} skill ${entry.name} has an invalid version: ${entry.version}`)
    }
    if (!entry.license.trim()) {
      throw new SkillIndexError(`index ${source} skill ${entry.name} declares no license`)
    }
    const sha256 = entry.package.sha256.toLowerCase()
    if (!SHA256_PATTERN.test(sha256)) {
      throw new SkillIndexError(`index ${source} skill ${entry.name} has an invalid sha256`)
    }
    const packageUrl = validateMarketUrl(entry.package.url, `package url of ${entry.name}`)
    const category = entry.category as SkillMarketCategory
    if (!CATEGORIES.includes(category)) {
      throw new SkillIndexError(`index ${source} skill ${entry.name} has an unknown category: ${entry.category}`)
    }
    if (entry.homepage !== undefined) {
      validateMarketUrl(entry.homepage, `homepage of ${entry.name}`)
    }
    skills.push({
      name: entry.name,
      version: entry.version,
      title: resolveText(entry.title) || entry.name,
      description: resolveText(entry.description),
      category,
      tags: entry.tags ?? [],
      author: entry.author,
      license: entry.license,
      homepage: entry.homepage,
      bytes: entry.package.bytes,
      sha256,
      packageUrl: packageUrl.href,
      permissions: entry.permissions,
      source,
    })
  }
  return skills
}

/**
 * Whether one version is newer than another.
 * @param candidate - Version from the index.
 * @param installed - Version currently on disk.
 * @returns True when `candidate` sorts after `installed`.
 */
export function isNewerVersion(candidate: string, installed: string): boolean {
  if (!semver.valid(candidate) || !semver.valid(installed)) return candidate !== installed
  return semver.gt(candidate, installed)
}
