/**
 * Durable records for the skill market. The table is authoritative for what
 * the market installed; directory contents alone never decide it, so a skill
 * copied in by hand is not reported as a market install.
 * @module @deepseek-ai/dsh-skill-market/src/storage
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

/** One installed skill record. */
export interface InstalledSkill {
  /** Installed version. */
  readonly version: string
  /** SHA-256 of the installed package. */
  readonly checksum: string
  /** Index URL the package came from. */
  readonly sourceUrl: string
  /** Epoch milliseconds of installation. */
  readonly installedAt: number
  /** Whether the directory currently sits under the enabled root. */
  readonly enabled: boolean
  /** Version replaced by the last upgrade, when there was one. */
  readonly previousVersion?: string | undefined
}

const installedSkillSchema = z.object({
  version: z.string(),
  checksum: z.string(),
  sourceUrl: z.string(),
  installedAt: z.number().int(),
  enabled: z.boolean(),
  previousVersion: z.string().optional(),
})

/** Market-wide settings that are not deployment configuration. */
export interface SkillMarketGlobal {
  /** Index URLs added from the page. */
  readonly indexUrls: readonly string[]
}

/** Domain holding market install records and page-added index URLs. */
export const skillMarketDomain = defineDomain({
  name: 'skill_market',
  version: 1,
  global: {
    schema: z.object({ indexUrls: z.array(z.string()) }),
    initial: { indexUrls: [] },
  },
  tables: {
    installed: domainTable<string, InstalledSkill>(installedSkillSchema),
  },
})
