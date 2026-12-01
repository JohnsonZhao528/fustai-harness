/**
 * In-process knowledge base ranking: weighted keyword counts over title, tags,
 * aliases, and content, combined with the query-to-entry cosine when the service
 * supplies it, with scope filtering as the single visibility enforcement point.
 * Entries stating one subject in one scope form a conflict group ordered by
 * authority, and every member but the most authoritative is flagged superseded.
 * @module @deepseek-ai/dsh-knowledge-base/src/search
 */

import { encodeScope } from './scope.ts'
import type {
  KnowledgeBaseEntry,
  KnowledgeBaseSearchOptions,
  KnowledgeBaseSearchResult,
} from './types.ts'

/** Characters of context kept before the first match in one snippet. */
const SNIPPET_CONTEXT = 80

/** Maximum snippet length in UTF-16 code units. */
const SNIPPET_MAX_LENGTH = 200

/** Title occurrences weigh three times a content occurrence. */
const TITLE_WEIGHT = 3

/** Tag occurrences weigh twice a content occurrence. */
const TAG_WEIGHT = 2

/**
 * Count non-overlapping case-insensitive occurrences of `needle` in `haystack`.
 * @param haystack - Text to scan.
 * @param needle - Lowercased query; empty counts nothing.
 * @returns The occurrence count.
 */
function countOccurrences(haystack: string, needle: string): number {
  if (haystack === '' || needle === '') return 0
  const lower = haystack.toLowerCase()
  let count = 0
  let at = lower.indexOf(needle)
  while (at !== -1) {
    count++
    at = lower.indexOf(needle, at + needle.length)
  }
  return count
}

/**
 * Score one entry against a lowercased query: three points per title
 * occurrence, two per tag or alias occurrence, one per content occurrence.
 * @param entry - Entry to score.
 * @param needle - Lowercased query; empty scores zero.
 * @returns The weighted score.
 */
export function searchScore(entry: KnowledgeBaseEntry, needle: string): number {
  if (needle === '') return 0
  return countOccurrences(entry.title, needle) * TITLE_WEIGHT
    + countOccurrences(entry.tags.join(' '), needle) * TAG_WEIGHT
    + countOccurrences(entry.aliases.join(' '), needle) * TAG_WEIGHT
    + countOccurrences(entry.content, needle)
}

/**
 * Excerpt the content around its first match, or take the head without one.
 * @param content - Entry body.
 * @param needle - Lowercased query; empty or an unmatched query takes the head.
 * @returns At most 200 characters of content.
 */
export function searchSnippet(content: string, needle: string): string {
  const at = needle === '' ? -1 : content.toLowerCase().indexOf(needle)
  if (at === -1) return content.slice(0, SNIPPET_MAX_LENGTH)
  const start = Math.max(0, at - SNIPPET_CONTEXT)
  return content.slice(start, start + SNIPPET_MAX_LENGTH)
}

/**
 * Semantic input to hybrid ranking and conflict grouping, resolved by the
 * service before it ranks. The service owns the defaults: every field here
 * comes from validated config, and `similarities` is absent when no query vector
 * exists.
 */
export interface KnowledgeBaseHybridRanking {
  /** Multiplier on the weighted keyword score. */
  readonly keywordWeight: number
  /** Multiplier on the query-to-entry cosine. */
  readonly vectorWeight: number
  /** Cosine below which a semantic match is not kept on its own. */
  readonly semanticThreshold: number
  /**
   * Token Jaccard above which two same-scope entries are treated as competing
   * statements of one subject. Equal or greater than 1 disables the token test,
   * leaving only an equal normalized title or shared tags to flag a group.
   */
  readonly conflictSimilarity: number
  /** Cosine per entry id; absent when the query was not embedded. */
  readonly similarities: ReadonlyMap<string, number> | undefined
}

/**
 * Ranking without a semantic signal: the keyword score alone, which is the
 * Phase 3a order. Every field is the neutral element, so a caller that passes no
 * ranking gets byte-for-byte keyword behaviour and conflict groups form only on
 * an equal title or a shared tag.
 */
const KEYWORD_ONLY_RANKING: KnowledgeBaseHybridRanking = Object.freeze({
  keywordWeight: 1,
  vectorWeight: 0,
  semanticThreshold: 1,
  conflictSimilarity: 1,
  similarities: undefined,
})

/** Split on anything that is not a letter or a digit, in any script. */
const TOKEN_SPLIT = /[^\p{L}\p{N}]+/u

/** A CJK character, whose runs tokenize as bigrams rather than whole words. */
const CJK_CHARACTER = /[\u3400-\u9fff\uf900-\ufaff]/

/**
 * Tokens that identify the subject an entry describes: title, tag, and alias
 * words. A CJK run contributes its bigrams as well as the whole run, because
 * splitting Chinese on punctuation would otherwise yield one token per phrase
 * and never match a rephrasing.
 * @param entry - Entry to tokenize.
 * @returns Distinct lowercase tokens.
 */
export function subjectTokens(entry: KnowledgeBaseEntry): ReadonlySet<string> {
  const tokens = new Set<string>()
  for (const text of [entry.title, entry.tags.join(' '), entry.aliases.join(' ')]) {
    for (const run of text.toLowerCase().split(TOKEN_SPLIT)) {
      if (run === '') continue
      tokens.add(run)
      if (!CJK_CHARACTER.test(run)) continue
      for (let index = 0; index + 1 < run.length; index++) tokens.add(run.slice(index, index + 2))
    }
  }
  return tokens
}

/**
 * Lowercase, trim, and collapse whitespace so a title compares by content.
 * @param title - Entry title.
 * @returns The comparable form.
 */
function normalizeTitle(title: string): string {
  return title.toLowerCase().trim().replace(/\s+/gu, ' ')
}

/**
 * Whether two entries state the same subject within one scope. A shared tag or
 * an equal normalized title always counts, because either is exactly the signal
 * a paraphrase around the same key escapes.
 * @param left - First entry.
 * @param right - Second entry.
 * @param similarity - Token Jaccard threshold from {@link KnowledgeBaseHybridRanking.conflictSimilarity}.
 * @returns Whether the two entries belong to one conflict group.
 */
export function sameSubject(
  left: KnowledgeBaseEntry,
  right: KnowledgeBaseEntry,
  similarity: number,
): boolean {
  if (encodeScope(left.scope) !== encodeScope(right.scope)) return false
  if (normalizeTitle(left.title) === normalizeTitle(right.title)) return true
  if (left.tags.some(tag => right.tags.includes(tag))) return true
  if (similarity > 1) return false
  const leftTokens = subjectTokens(left)
  const rightTokens = subjectTokens(right)
  if (leftTokens.size === 0 || rightTokens.size === 0) return false
  let shared = 0
  for (const token of leftTokens) if (rightTokens.has(token)) shared++
  return shared / (leftTokens.size + rightTokens.size - shared) > similarity
}

/**
 * Whether `left` states the same subject more authoritatively than `right`: a
 * user confirmation outranks recency, and between equally sourced entries the
 * newer one wins.
 */
function outranks(left: KnowledgeBaseEntry, right: KnowledgeBaseEntry): boolean {
  if (left.confidence !== right.confidence) return left.confidence > right.confidence
  return left.updatedAt > right.updatedAt
}

/**
 * Ids of entries a more authoritative same-subject sibling in the same scope
 * supersedes. The flag is a hint, never a deletion: both entries stay listed
 * until the user removes one.
 * @param entries - Visible entries, in any order.
 * @param similarity - Token Jaccard threshold for grouping.
 * @returns Ids of the superseded entries.
 */
export function supersededEntryIds(
  entries: readonly KnowledgeBaseEntry[],
  similarity: number,
): ReadonlySet<string> {
  const superseded = new Set<string>()
  for (const entry of entries) {
    if (entries.some(other => other.id !== entry.id && sameSubject(entry, other, similarity)
      && outranks(other, entry))) {
      superseded.add(entry.id)
    }
  }
  return superseded
}

/**
 * Rank visible entries against one query. Scope filtering here is the only
 * visibility enforcement, so callers must pass every scope they may read.
 *
 * `categories` removes entries filed elsewhere, unless `categoryWeight` is
 * positive, in which case those entries are kept and merely rank below the
 * named categories: a filter loses the right entry when the caller guesses a
 * category wrong, a weight only demotes it.
 *
 * The score is `keyword * keywordWeight + cosine * vectorWeight`. Literal
 * evidence outranks fuzzy semantic evidence by default, so a wrong vector guess
 * can never demote an exact match; with no literal evidence the cosine term
 * alone orders the paraphrase hits. An entry is kept when it has keyword or
 * category evidence, or a cosine at or above `semanticThreshold`. A positive
 * score alone is not evidence, because `vectorWeight` can lift a wrong entry
 * above zero without the query ever matching it.
 *
 * Ties break by authority: a user-confirmed entry outranks a model-written one,
 * and otherwise the more recently updated entry wins, so two statements about
 * one subject read newest-authoritative-first. An entry with a more
 * authoritative same-subject sibling in the same scope is flagged `superseded`.
 * @param entries - Entries to search, in any order.
 * @param query - Case-insensitive needle; empty keeps every visible entry at score zero.
 * @param options - Allowed scopes, optional category preference, and result limit.
 * @param ranking - Hybrid weights, conflict threshold, and per-entry cosine; absent ranks on keywords alone.
 * @returns Ranked hits and the pre-limit match count.
 */
export function searchEntries(
  entries: readonly KnowledgeBaseEntry[],
  query: string,
  options: KnowledgeBaseSearchOptions,
  ranking: KnowledgeBaseHybridRanking = KEYWORD_ONLY_RANKING,
): KnowledgeBaseSearchResult {
  const visible = new Set(options.allowedScopes.map(encodeScope))
  const needle = query.toLowerCase()
  const named = options.categories === undefined ? undefined : new Set(options.categories)
  const weight = options.categoryWeight ?? 0
  const visibleEntries = entries.filter(entry => visible.has(encodeScope(entry.scope)))
  const superseded = supersededEntryIds(visibleEntries, ranking.conflictSimilarity)
  const matches = visibleEntries
    .filter(entry => named === undefined || weight > 0 || named.has(entry.category))
    .map((entry) => {
      const bonus = named !== undefined && weight > 0 && named.has(entry.category) ? weight : 0
      const keyword = searchScore(entry, needle)
      const cosine = ranking.similarities?.get(entry.id)
      const score = keyword * ranking.keywordWeight
        + (cosine === undefined ? 0 : cosine) * ranking.vectorWeight
        + bonus
      return { entry, score, literal: keyword + bonus, cosine }
    })
    .filter(({ literal, cosine }) => literal > 0
      || needle === ''
      || (cosine !== undefined && cosine >= ranking.semanticThreshold))
    .toSorted((left, right) => right.score - left.score
      || right.entry.confidence - left.entry.confidence
      || right.entry.updatedAt - left.entry.updatedAt)
  const hits = matches.slice(0, options.limit ?? matches.length)
    .map(({ entry, score }) => ({
      id: entry.id,
      title: entry.title,
      scope: entry.scope,
      category: entry.category,
      categoryName: entry.categoryName,
      snippet: searchSnippet(entry.content, needle),
      updatedAt: entry.updatedAt,
      superseded: superseded.has(entry.id),
      score,
    }))
  return { hits, total: matches.length }
}
