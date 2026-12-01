/**
 * Category identity shared by Host validation and the Knowledge page: the ids
 * that predate the categories table, plus the normalization every write matches
 * on before creating a record. These are wire constants with no runtime
 * identity, so a Client bundle may inline them through the `./categories`
 * export.
 * @module @deepseek-ai/dsh-knowledge-base/src/categories
 */

/**
 * Category ids that existed while categories were a closed set, in display
 * order. Each also names the category record the storage upgrade seeds, so
 * entries and Clients written against the closed set keep resolving.
 */
export const SEEDED_KNOWLEDGE_BASE_CATEGORIES = [
  'user',
  'operation',
  'project',
  'preference',
  'reference',
  'other',
] as const

/** One category id fixed in source because shipped data already uses it. */
export type SeededKnowledgeBaseCategory = (typeof SEEDED_KNOWLEDGE_BASE_CATEGORIES)[number]

/** Category assigned when a request or a stored entry names none. */
export const DEFAULT_KNOWLEDGE_BASE_CATEGORY: SeededKnowledgeBaseCategory = 'other'

/** Longest accepted category display name, in UTF-16 code units. */
export const MAX_CATEGORY_NAME_LENGTH = 40

/**
 * Narrow an untrusted value to a seeded category id.
 * @param value - Category id read from storage or sent by a request.
 * @returns Whether the value names one of the ids fixed in source.
 */
export function isSeededKnowledgeBaseCategory(value: string): value is SeededKnowledgeBaseCategory {
  return (SEEDED_KNOWLEDGE_BASE_CATEGORIES as readonly string[]).includes(value)
}

/**
 * Reduce a display name to the identity key a write matches on. Unicode
 * NFKC folding plus case and whitespace folding make 'Project Info',
 * 'project  info', and 'Ｐｒｏｊｅｃｔ Ｉｎｆｏ' one key; the returned empty string means
 * the name carries no visible text.
 * @param name - Display name from a request or a model proposal.
 * @returns The normalized identity key.
 */
export function normalizeCategoryName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}
