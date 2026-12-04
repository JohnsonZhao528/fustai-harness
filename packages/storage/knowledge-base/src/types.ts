/**
 * Wire types shared by the knowledge base service and the Knowledge page.
 * @module @deepseek-ai/dsh-knowledge-base/src/types
 */

import type { KnowledgeBaseScope, KnowledgeBaseScopeInput } from './scope.ts'

export type { KnowledgeBaseScope, KnowledgeBaseScopeInput } from './scope.ts'

/**
 * Who produced an entry. A page create or edit is `user`; a capture pass that
 * summarised a conversation is `capture`. The value feeds the derived
 * {@link KnowledgeBaseEntry.confidence} and orders competing entries.
 */
export type KnowledgeBaseEntrySource = 'user' | 'capture'

/** One durable note. */
export interface KnowledgeBaseEntry {
  /** Stable identifier. */
  readonly id: string
  /** Display title. */
  readonly title: string
  /** Markdown-ish free text. */
  readonly content: string
  /** Normalized tags used by local filtering. */
  readonly tags: readonly string[]
  /**
   * Model-written alternative names and keywords, empty when none. Ranked with
   * the same weight as tags; unlike tags they are never edited from the page.
   */
  readonly aliases: readonly string[]
  /** Category id; always resolved, never absent on the wire. */
  readonly category: string
  /** Display name of {@link category}; equals the id when its record is missing. */
  readonly categoryName: string
  /** Visibility of the entry: user-level or one project's memory. */
  readonly scope: KnowledgeBaseScope
  /** Who produced the entry; see {@link KnowledgeBaseEntrySource}. */
  readonly source: KnowledgeBaseEntrySource
  /**
   * Session ids the entry was captured from, empty for a user-authored entry.
   * Weak references kept so the page can name where a capture came from even
   * after the source session is gone: an id here may no longer resolve.
   */
  readonly originSessionIds: readonly string[]
  /**
   * Derived reliability in `[0, 1]`, never model-generated: a user-authored or
   * recently verified entry scores 1, a model-written entry the user has never
   * confirmed scores lower. Used to order entries competing on the same subject.
   */
  readonly confidence: number
  /**
   * Epoch milliseconds of the last confirmation that the entry is still
   * correct; `null` when never confirmed.
   */
  readonly lastVerifiedAt: number | null
  /**
   * Repository identity the entry was captured from, or `null` when it is not
   * tied to one. Two repositories that share a workspace stay apart through
   * this value; a null value means the page cannot promise that isolation.
   */
  readonly projectId: string | null
  /** Why the entry holds {@link scope}, as stated when it was filed, or `null`. */
  readonly scopeReason: string | null
  /** Epoch milliseconds of creation. */
  readonly createdAt: number
  /** Epoch milliseconds of the last edit. */
  readonly updatedAt: number
}

/** One category the page may offer, with how many entries currently use it. */
export interface KnowledgeBaseCategoryRecord {
  /** Category id entries store. */
  readonly id: string
  /** Display name; the page prefers its own label for the seeded ids. */
  readonly name: string
  /** Entries currently filed under this category. */
  readonly entryCount: number
}

/** Full page payload. */
export interface KnowledgeBaseSnapshot {
  /** Entries ordered by most recently updated first. */
  readonly entries: readonly KnowledgeBaseEntry[]
  /** Every category, most-used first. */
  readonly categories: readonly KnowledgeBaseCategoryRecord[]
  /** Epoch milliseconds of the read. */
  readonly refreshedAt: number
}

/** Request body that creates an entry. */
export interface KnowledgeBaseCreateRequest {
  /** Display title; trimmed and required. */
  readonly title: string
  /** Entry body. */
  readonly content: string
  /** Tags; trimmed, de-duplicated, and capped by the service. */
  readonly tags: readonly string[]
  /**
   * Category display name; absent means the default category. The service
   * reuses the category whose normalized name matches, creating it otherwise.
   */
  readonly category?: string | undefined
  /** Visibility of the entry; absent means user level. */
  readonly scope?: KnowledgeBaseScopeInput | undefined
}

/** Request body that replaces an entry's editable fields. */
export interface KnowledgeBaseUpdateRequest extends KnowledgeBaseCreateRequest {
  /** Entry id. */
  readonly id: string
}

/** Request body addressing one entry. */
export interface KnowledgeBaseIdRequest {
  /** Entry id. */
  readonly id: string
}

/** Request body merging one category into another. */
export interface KnowledgeBaseMergeCategoryRequest {
  /** Category whose entries move out; removed once empty. */
  readonly from: string
  /** Category that keeps the moved entries. */
  readonly to: string
}

/** Request body renaming one category. */
export interface KnowledgeBaseRenameCategoryRequest {
  /** Category id. */
  readonly id: string
  /** New display name; must not normalize to another category's name. */
  readonly name: string
}

/** Machine-readable failure classes returned to the page. */
export type KnowledgeBaseErrorCode = 'not-found' | 'invalid' | 'disk'

/** Successful create, update, or removal. */
export interface KnowledgeBaseSuccess {
  /** Discriminant for the mutation result. */
  readonly ok: true
  /** Entry after the mutation; absent for removal. */
  readonly entry?: KnowledgeBaseEntry
}

/** Failed create, update, or removal. */
export interface KnowledgeBaseFailure {
  /** Discriminant for the mutation result. */
  readonly ok: false
  /** Stable failure class for UI copy selection. */
  readonly code: KnowledgeBaseErrorCode
  /** Human-readable failure detail, safe to display. */
  readonly message: string
}

/** Result of a mutating knowledge base operation. */
export type KnowledgeBaseMutationResult = KnowledgeBaseSuccess | KnowledgeBaseFailure

/**
 * Why one conversation was left out of a capture pass. Only `failed-too-often`
 * names a conversation a forced retry can still capture; every other code means
 * the conversation itself has nothing to capture until it changes.
 */
export type KnowledgeBaseCaptureSkipCode =
  /** The session log could not be read this pass. */
  | 'unreadable'
  /** No user-authored text was recorded. */
  | 'no-user-text'
  /** The user text is shorter than the configured minimum. */
  | 'too-short'
  /** No assistant reply was recorded. */
  | 'no-assistant-reply'
  /** Past the attempt cap; retried only when the conversation changes. */
  | 'failed-too-often'

/** Why one conversation was left out of a capture pass. */
export interface KnowledgeBaseCaptureSkip {
  /** Session id of the conversation that was left out. */
  readonly sessionId: string
  /** Stored title of that conversation; empty when it has none. */
  readonly title: string
  /** Stable skip class, so a caller never matches on human-readable copy. */
  readonly code: KnowledgeBaseCaptureSkipCode
  /** Human-readable reason, safe to display. */
  readonly reason: string
}

/** Counts and skips reported after one capture pass. */
export interface KnowledgeBaseCaptureResult {
  /** Conversations the capture model judged and wrote. */
  readonly captured: number
  /** Entries created across those conversations. */
  readonly created: number
  /** Captured items whose text held a credential and was redacted before writing. */
  readonly redacted: number
  /**
   * Conversations left alone because an earlier pass already handled them and no
   * model call was spent. An organize pass also counts here a conversation it
   * skipped without reading its transcript.
   */
  readonly unchanged: number
  /** Conversations this pass examined after skipping ones an earlier pass already handled. */
  readonly conversationsChecked: number
  /** Conversations skipped without reading their transcript because an earlier pass handled them. */
  readonly conversationsHandled: number
  /** Conversations left out, each with its reason. */
  readonly skipped: readonly KnowledgeBaseCaptureSkip[]
  /** Conversations deferred because the call budget for the hour or day was spent. */
  readonly deferred: number
  /** Conversations whose capture call failed. */
  readonly failed: number
  /** Epoch milliseconds of the pass. */
  readonly capturedAt: number
}

/** Request body that captures conversations now. */
export interface KnowledgeBaseCaptureRequest {
  /** One session id to capture; absent scans the most recent conversations. */
  readonly sessionId?: string | undefined
  /**
   * Re-judge the named conversation even when its content digest is unchanged
   * and a stored record already resolves it, resetting the attempt counter for
   * this pass. The page uses it to retry a conversation it listed as skipped,
   * including one an earlier pass suppressed.
   */
  readonly force?: boolean | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A capture pass stored new entries, so an open page can re-read them
     * without waiting for a manual reload.
     * @mode emit
     */
    'knowledge-base/changed'(): void
  }
}

/** Counts reported after importing conversations and normalizing the stored entries. */
export interface KnowledgeBaseOrganizeResult {
  /** Stored entries inspected. */
  readonly scanned: number
  /** Conversations this pass examined after skipping ones an earlier pass already handled. */
  readonly conversationsChecked: number
  /** Conversations skipped without reading their transcript because an earlier pass handled them. */
  readonly conversationsHandled: number
  /** Conversations whose capture produced new entries. */
  readonly imported: number
  /** Entries created by capture during this pass. */
  readonly entriesCreated: number
  /** Conversations left out of capture, each with its reason. */
  readonly skipped: readonly KnowledgeBaseCaptureSkip[]
  /** Conversations deferred because the hourly or daily capture budget was spent. */
  readonly deferred: number
  /** Entries whose category was filled in or repaired. */
  readonly categorized: number
  /** Entries whose tags were trimmed, de-duplicated, or reordered. */
  readonly tagsNormalized: number
  /** Exact duplicate entries removed. */
  readonly duplicatesRemoved: number
  /** Legacy entries whose category was re-derived by the model this pass. */
  readonly reclassified: number
  /** Categories the model folded into a broader category this pass. */
  readonly consolidated: number
  /** Conversations whose capture call failed. */
  readonly degraded: number
  /** Captured entries whose text was redacted before it was written. */
  readonly redacted: number
  /** Epoch milliseconds of the pass. */
  readonly organizedAt: number
}

/** Options constraining one in-process search. */
export interface KnowledgeBaseSearchOptions {
  /**
   * Category ids the caller named; absent keeps every category. With
   * {@link categoryWeight} above zero these ids rank their entries instead of
   * removing the others, so a wrong guess demotes rather than loses a match.
   */
  readonly categories?: readonly string[] | undefined
  /**
   * Bonus added to the score of an entry whose category is named in
   * {@link categories}; zero (the default) makes {@link categories} a filter.
   */
  readonly categoryWeight?: number | undefined
  /** Scopes the caller may read; entries outside these scopes are invisible. */
  readonly allowedScopes: readonly KnowledgeBaseScope[]
  /** Maximum hits returned; absent returns every match. */
  readonly limit?: number | undefined
}

/** One ranked search match. */
export interface KnowledgeBaseSearchHit {
  /** Entry id. */
  readonly id: string
  /** Entry title. */
  readonly title: string
  /** Entry scope, as stored. */
  readonly scope: KnowledgeBaseScope
  /** Category id. */
  readonly category: string
  /** Display name of {@link category}. */
  readonly categoryName: string
  /** Content excerpt around the first match, or the content head without one. */
  readonly snippet: string
  /** Epoch milliseconds of the entry's last edit, so a caller can date it. */
  readonly updatedAt: number
  /**
   * Another visible entry in the same scope describes the same subject more
   * authoritatively, so this one may be superseded. A hint for the model, not a
   * deletion: the service keeps both entries until the user removes one.
   */
  readonly superseded: boolean
  /**
   * Hybrid match score: weighted keyword evidence plus the query-to-entry cosine
   * scaled by the configured vector weight. Zero when the query is empty.
   */
  readonly score: number
}

/** Result of one in-process search. */
export interface KnowledgeBaseSearchResult {
  /** Hits ordered by score, then most authoritative, then most recently updated. */
  readonly hits: readonly KnowledgeBaseSearchHit[]
  /** Matching entries before the limit was applied. */
  readonly total: number
}

/** One entry named by a duplicate suggestion. */
export interface KnowledgeBaseDuplicateEntry {
  /** Entry id. */
  readonly id: string
  /** Entry title. */
  readonly title: string
  /** Visibility of the entry; both members of a group share it. */
  readonly scope: KnowledgeBaseScope
}

/**
 * Two entries whose stored vectors are near-duplicates. A suggestion only: the
 * service deletes nothing, and the page decides whether to offer a merge.
 */
export interface KnowledgeBaseDuplicateGroup {
  /** The two entries, in the order the read found them. */
  readonly entries: readonly KnowledgeBaseDuplicateEntry[]
  /** Cosine between the two vectors, at or above the configured threshold. */
  readonly similarity: number
  /** Epoch milliseconds of the read. */
  readonly generatedAt: number
}
