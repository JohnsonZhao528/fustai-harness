/**
 * Built-in knowledge base Host service behind `ctx.remote.knowledgeBase`.
 * Entries are stored in a non-session domain and listed newest-first; searching
 * happens on the page so a keystroke never crosses the remote boundary.
 * @module @deepseek-ai/dsh-knowledge-base
 */

import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type { Context } from '@deepseek-ai/cordis'
import type { EmbeddingModel, EmbeddingService, EmbeddingVector } from '@deepseek-ai/dsh-embedding'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionQueryEngine, SessionRecord } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import {
  knowledgeBaseDomain,
  type StoredCapture,
  type StoredCaptureSlot,
  type StoredKnowledgeBaseEmbedding,
  type StoredKnowledgeBaseEntry,
} from './storage.ts'
import {
  duplicateGroups,
  embeddingContentHash,
  embeddingInput,
  embeddingIsStale,
  embeddingRow,
  querySimilarities,
} from './embedding.ts'
import { classifyEntry, consolidateCategoryNames, type CategoryInventoryItem, type OrganizeModel } from './organize.ts'
import {
  buildConversationView,
  planCapture,
  redactSecrets,
  type CaptureItem,
  type CapturePlan,
  type CapturedSlotHint,
  type ConversationView,
} from './capture.ts'
import { searchEntries, type KnowledgeBaseHybridRanking } from './search.ts'
import { rerankHits } from './rerank.ts'
import {
  DEFAULT_KNOWLEDGE_BASE_CATEGORY,
  isSeededKnowledgeBaseCategory,
  MAX_CATEGORY_NAME_LENGTH,
  normalizeCategoryName,
  SEEDED_KNOWLEDGE_BASE_CATEGORIES,
} from './categories.ts'
import {
  directoryScope,
  encodeScope,
  parseScope,
  resolveScope,
  USER_SCOPE,
  type KnowledgeBaseScope,
} from './scope.ts'
import {
  type KnowledgeBaseCaptureRequest,
  type KnowledgeBaseCaptureResult,
  type KnowledgeBaseCaptureSkip,
  type KnowledgeBaseCategoryRecord,
  type KnowledgeBaseCreateRequest,
  type KnowledgeBaseDuplicateGroup,
  type KnowledgeBaseEntry,
  type KnowledgeBaseEntrySource,
  type KnowledgeBaseIdRequest,
  type KnowledgeBaseMergeCategoryRequest,
  type KnowledgeBaseMutationResult,
  type KnowledgeBaseOrganizeResult,
  type KnowledgeBaseRenameCategoryRequest,
  type KnowledgeBaseSearchHit,
  type KnowledgeBaseSearchOptions,
  type KnowledgeBaseSearchResult,
  type KnowledgeBaseSnapshot,
  type KnowledgeBaseUpdateRequest,
} from './types.ts'

export type * from './types.ts'
export type * from './categories.ts'
export type { KnowledgeBaseScope, KnowledgeBaseScopeInput } from './scope.ts'
export { encodeScope, USER_SCOPE } from './scope.ts'
export { knowledgeBaseDomain } from './storage.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Durable built-in knowledge base. */
    knowledgeBase: KnowledgeBaseService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Producer tag and formed context of one automatic knowledge-base recall injection. */
    'dsh-knowledge-base-recall': { kind: 'dsh-knowledge-base-recall' } & ContextFormed
  }
}

/** Maximum title length in UTF-16 code units. */
const MAX_TITLE_LENGTH = 200

/** Maximum body length in UTF-16 code units. */
const MAX_CONTENT_LENGTH = 200_000

/** Maximum number of tags kept per entry. */
const MAX_TAGS = 20

/** Maximum length of one tag. */
const MAX_TAG_LENGTH = 40

/** Hard ceiling on model-written aliases stored per entry; a capture pass applies the configured `maxAliases` below it. */
const MAX_ALIASES = 8

/** Most recent sessions one startup or explicit pass inspects. */
const MAX_SCANNED_SESSIONS = 50

/** Most sessions one startup or explicit pass sends to the capture model. */
const MAX_CAPTURED_SESSIONS = 10

/** Tag attached to every entry created by a capture pass. */
const CONVERSATION_TAG = 'conversation'

/** Milliseconds between drains of the capture queue that a call budget deferred. */
const CAPTURE_QUEUE_INTERVAL_MS = 60_000

/** Minimum characters of user text one automatic recall needs before it searches. */
const RECALL_MIN_QUERY_CHARS = 2

/** Epoch-hour counters older than this many hours are pruned. */
const CAPTURE_USAGE_HOUR_RETENTION = 25

/** Epoch-day counters older than this many days are pruned. */
const CAPTURE_USAGE_DAY_RETENTION = 2

/**
 * Highest keyword score that still counts as no signal: the query appears once
 * in the body and nowhere in the title, tags, or aliases. Everything above it
 * names the match itself, so a model would only reorder on the same evidence.
 */
const WEAK_MATCH_SCORE = 1

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/**
 * Most entries one embedding call receives. A local model batches within one
 * inference pass, and a smaller batch keeps a first backfill responsive on a
 * modest device.
 */
const EMBEDDING_BATCH_SIZE = 16

/** Entry text awaiting a vector row. */
interface EmbeddingTarget {
  /** Entry the row belongs to. */
  readonly id: string
  /** Text to embed. */
  readonly text: string
  /** Digest of `text`, stored so a later pass can skip the entry. */
  readonly contentHash: string
}

/** Mounted embedding provider together with the model identity it serves now. */
interface EmbeddingIdentity {
  readonly provider: EmbeddingService
  readonly model: EmbeddingModel
}

/** Hybrid ranking weights taken from config, before any query is embedded. */
type RankingWeights = Omit<KnowledgeBaseHybridRanking, 'similarities'>

/** Plugin config for the knowledge base service; fields with schema defaults are optional. */
export interface Config {
  /** Organize-model provider; required together with `model`, and absence disables model organization and capture. */
  readonly provider?: string
  /** Organize-model id; required together with `provider`, and absence disables model organization and capture. */
  readonly model?: string
  /** Maximum UTF-8 bytes in one organize or capture model input. @default 24000 */
  readonly maxInputBytes?: number
  /**
   * Output-token cap for one organize or capture model call. A capture reply
   * carries several items of up to 500 characters, so the cap must cover the
   * whole JSON document; truncation is an unparseable reply. @default 4096
   */
  readonly maxOutputTokens?: number
  /** End-to-end deadline in milliseconds for one organize or capture model call. @default 60000 */
  readonly timeoutMs?: number
  /** Most legacy entries one organize pass may reclassify. @default 50 */
  readonly maxReclassifyPerPass?: number
  /**
   * Most categories an organize pass may leave in use. A model may name a new
   * category only while the set stays under this limit, and a set above it is
   * folded down to it. @default 8
   */
  readonly maxCategories?: number
  /**
   * Inject the best knowledge base matches for the current input before a turn
   * begins. Off by default: the injection spends context on every turn, and a
   * wrong match is worse than none. @default false
   */
  readonly autoRecall?: boolean
  /** Most entries one automatic recall injects. @default 3 */
  readonly recallLimit?: number
  /** Most entries one automatic recall considers before trimming to `recallLimit`. @default 12 */
  readonly recallCandidates?: number
  /** Minimum characters of user text before a conversation is worth a capture call. @default 200 */
  readonly captureMinChars?: number
  /** Most items one capture pass extracts from one conversation. @default 3 */
  readonly maxItemsPerSession?: number
  /** Capture model calls allowed per rolling hour; over-limit work waits in a queue. @default 12 */
  readonly maxCallsPerHour?: number
  /** Capture model calls allowed per day; over-limit work waits in a queue. @default 60 */
  readonly maxCallsPerDay?: number
  /** Capture attempts per conversation before it is left alone until its content changes. @default 3 */
  readonly maxAttempts?: number
  /** Capture conversations that came from a subagent. @default false */
  readonly captureSubagents?: boolean
  /** Milliseconds of quiet after a turn ends before its conversation is captured. @default 20000 */
  readonly captureDebounceMs?: number
  /** Most alternative names one captured item may carry. @default 4 */
  readonly maxAliases?: number
  /**
   * Most weakly matched hits one search may send to the organize model for
   * reordering. Zero disables model reranking. @default 8
   */
  readonly rerankCandidates?: number
  /**
   * Multiplier on weighted keyword evidence in the hybrid search score. It is
   * never below the vector weight's contribution for a literal match, so a wrong
   * vector cannot demote an exact hit. @default 1
   */
  readonly keywordWeight?: number
  /**
   * Multiplier on query-to-entry cosine. Zero ranks on keywords alone, which is
   * what a device without a local model falls back to anyway. @default 1
   */
  readonly vectorWeight?: number
  /**
   * Cosine a paraphrase must reach to be kept without literal evidence. Below a
   * small model's noise floor it adds wrong entries; above it, recall drops.
   * @default 0.7
   */
  readonly semanticThreshold?: number
  /**
   * Token Jaccard above which two entries in one scope are treated as competing
   * statements of one subject, so at most the most authoritative is injected.
   * `1` disables the token test and leaves only an equal title or a shared tag to
   * group entries. @default 0.6
   */
  readonly conflictSimilarity?: number
}

/** Config after the plugin system applied the schema defaults. */
type ResolvedConfig = Required<Config>

/** One capture pass's selection of conversations and its model-call budget. */
interface CaptureTargets {
  /** Session ids to capture; absent scans the most recent root conversations. */
  readonly sessionIds?: readonly string[] | undefined
  /** Most conversations this pass sends to the capture model. */
  readonly limit: number
  /** Re-judge every named conversation even when its content digest is unchanged. */
  readonly force?: boolean | undefined
  /**
   * A person asked for this pass now, so the hourly and daily caps only record
   * the spend instead of deferring work.
   */
  readonly explicit?: boolean | undefined
  /**
   * Leave a conversation this service already handled successfully out of the
   * pass without reading its transcript, so repeated organize passes cost nothing
   * on unchanged history. A conversation whose last attempt failed, or which was
   * suppressed as too short, is still read and retried.
   */
  readonly skipHandled?: boolean | undefined
}

/** Resolved capture behavior; present only when the organize model is configured. */
interface CaptureSettings {
  /** Route and bounds of the model every capture call uses. */
  readonly model: OrganizeModel
  /** Minutes of quiet after a turn ends before its conversation is captured. */
  readonly debounceMs: number
  /** Minimum characters of user text a conversation needs before it is worth a call. */
  readonly minChars: number
  /** Most items one pass extracts from one conversation. */
  readonly maxItems: number
  /** Most alternative names one item may carry. */
  readonly maxAliases: number
  /** Most model calls one pass may spend before it queues the rest. */
  readonly maxCallsPerHour: number
  /** Most model calls one day may spend. */
  readonly maxCallsPerDay: number
  /** Attempts per conversation before it is left alone until its content changes. */
  readonly maxAttempts: number
  /** Whether conversations that came from a subagent are captured. */
  readonly subagents: boolean
}

/** Resolved automatic recall behavior. */
interface RecallSettings {
  /** Whether a turn start injects the best matches for the current input. */
  readonly inject: boolean
  /** Most entries one injection carries. */
  readonly limit: number
  /** Most entries search considers before trimming to `limit`. */
  readonly candidates: number
}

/** Resolved search reranking behavior; present only when the organize model is configured. */
interface RerankSettings {
  /** Route and bounds of the model every rerank call uses. */
  readonly model: OrganizeModel
  /** Most weakly matched hits one rerank call may order. */
  readonly candidates: number
}

/**
 * Create, update, list, and remove durable knowledge base entries.
 *
 * Writes are validated and normalized here so every reader sees the same tag
 * spelling and the page can trust the payload it receives. With the optional
 * organize model configured, the service also captures durable facts from
 * conversations as they finish, reclassifies legacy entries, and — when
 * `autoRecall` is on — injects the best matches before a turn.
 */
export class KnowledgeBaseService extends TypertRemoteService {
  static inject = ['storageDomain', 'llm', 'workspaceRegistry']

  /** Validated plugin config schema. */
  static Config: z<Config> = z.object({
    provider: z.string(),
    model: z.string(),
    maxInputBytes: z.number().step(1).min(256).max(1_000_000).default(24_000),
    maxOutputTokens: z.number().step(1).min(64).max(8_192).default(4_096),
    timeoutMs: z.number().step(1).min(1_000).max(MAX_TIMER_DELAY_MS).default(60_000),
    maxReclassifyPerPass: z.number().step(1).min(1).max(1_000).default(50),
    maxCategories: z.number().step(1).min(2).max(100).default(8),
    autoRecall: z.boolean().default(false),
    recallLimit: z.number().step(1).min(1).max(20).default(3),
    recallCandidates: z.number().step(1).min(1).max(100).default(12),
    captureMinChars: z.number().step(1).min(0).max(200_000).default(200),
    maxItemsPerSession: z.number().step(1).min(1).max(10).default(3),
    maxCallsPerHour: z.number().step(1).min(0).max(10_000).default(12),
    maxCallsPerDay: z.number().step(1).min(0).max(100_000).default(60),
    maxAttempts: z.number().step(1).min(1).max(100).default(3),
    captureSubagents: z.boolean().default(false),
    captureDebounceMs: z.number().step(1).min(0).max(MAX_TIMER_DELAY_MS).default(20_000),
    maxAliases: z.number().step(1).min(0).max(8).default(4),
    rerankCandidates: z.number().step(1).min(0).max(20).default(8),
    keywordWeight: z.number().min(0).max(10).default(1),
    vectorWeight: z.number().min(0).max(10).default(1),
    semanticThreshold: z.number().min(0).max(1).default(0.7),
    conflictSimilarity: z.number().min(0).max(1).default(0.6),
  })

  /** Open domain, resolved after the one-time category seed. */
  private readonly ready: Promise<Domain<typeof knowledgeBaseDomain>>

  /** Resolved organize model, or `undefined` when the model is not configured. */
  private readonly organizeModel: OrganizeModel | undefined

  /** Resolved capture behavior, or `undefined` without an organize model. */
  private readonly capture: CaptureSettings | undefined

  /** Most categories the model may keep in use. */
  private readonly maxCategories: number

  /** Resolved automatic recall behavior. */
  private readonly recall: RecallSettings

  /** Resolved rerank behavior, or `undefined` without an organize model. */
  private readonly rerank: RerankSettings | undefined

  /** Resolved hybrid ranking weights; `similarities` is filled per search. */
  private readonly ranking: RankingWeights

  /** Debounce timers keyed by session id, so an edited conversation recaptures once. */
  private readonly captureTimers = new Map<string, NodeJS.Timeout>()

  /** Sessions a call budget or a pass limit deferred, drained on the next interval. */
  private readonly captureQueue = new Set<string>()

  /** True while one capture pass runs; a second pass is dropped rather than interleaved. */
  private capturing = false

  /**
   * @param ctx - Host context providing durable domain storage, the LLM service, and the workspace registry.
   * @param config - Validated plugin config.
   * @throws when only one of `provider`/`model` is configured.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'knowledgeBase')
    if ((config.provider === undefined) !== (config.model === undefined)) {
      throw new Error('knowledge-base: provider and model must be configured together')
    }
    // The plugin system ran the Config schema, so defaulted fields are present.
    const resolved = config as ResolvedConfig
    // provider and model carry no schema default, so their presence comes from `config`, not `resolved`.
    this.organizeModel = config.provider !== undefined && config.model !== undefined
      ? {
        provider: config.provider,
        model: config.model,
        maxInputBytes: resolved.maxInputBytes,
        maxOutputTokens: resolved.maxOutputTokens,
        timeoutMs: resolved.timeoutMs,
        maxReclassifyPerPass: resolved.maxReclassifyPerPass,
      }
      : undefined
    this.maxCategories = resolved.maxCategories
    this.capture = this.organizeModel === undefined
      ? undefined
      : {
        model: this.organizeModel,
        debounceMs: resolved.captureDebounceMs,
        minChars: resolved.captureMinChars,
        maxItems: resolved.maxItemsPerSession,
        maxAliases: resolved.maxAliases,
        maxCallsPerHour: resolved.maxCallsPerHour,
        maxCallsPerDay: resolved.maxCallsPerDay,
        maxAttempts: resolved.maxAttempts,
        subagents: resolved.captureSubagents,
      }
    this.recall = {
      inject: resolved.autoRecall,
      limit: resolved.recallLimit,
      candidates: resolved.recallCandidates,
    }
    this.rerank = this.organizeModel === undefined
      ? undefined
      : { model: this.organizeModel, candidates: resolved.rerankCandidates }
    this.ranking = {
      keywordWeight: resolved.keywordWeight,
      vectorWeight: resolved.vectorWeight,
      semanticThreshold: resolved.semanticThreshold,
      conflictSimilarity: resolved.conflictSimilarity,
    }
    if (this.capture === undefined) {
      ctx.logger.warn(
        'knowledge-base: conversation capture is off because no organize model is configured; '
        + 'set provider and model to remember conversations',
      )
    }
    this.ready = ctx.storageDomain
      .open(knowledgeBaseDomain)
      .then(async (domain) => {
        await this.seedCategories(domain)
        return domain
      })
    void this.ready
      .then(async (domain) => {
        try {
          await this.organizeDomain(domain)
          await this.adoptConversationCaptures(domain)
          await this.captureSessions(domain, { limit: MAX_CAPTURED_SESSIONS })
        } catch (error: unknown) {
          ctx.logger.warn(`knowledge-base: automatic organization failed: ${String(error)}`)
        }
        // Vectors are what semantic search needs, so a capture failure above must
        // not be the reason a first backfill never runs.
        await this.backfillEmbeddings(domain)
      })
      .catch((error: unknown) => {
        ctx.logger.warn(`knowledge-base: automatic embedding backfill failed: ${String(error)}`)
      })
    const capture = this.capture
    if (capture !== undefined) {
      ctx.on('session/event', (session, event) => {
        if (event.type !== 'turn/end') return
        this.scheduleCapture(capture, session.id)
      })
      ctx.effect(() => {
        const timer = setInterval(() => { void this.drainCaptureQueue() }, CAPTURE_QUEUE_INTERVAL_MS)
        timer.unref()
        return () => { clearInterval(timer) }
      }, 'knowledge-base: capture queue')
    }
    if (this.recall.inject) this.registerRecall(ctx)
    ctx.effect(() => async () => {
      for (const timer of this.captureTimers.values()) clearTimeout(timer)
      this.captureTimers.clear()
      this.captureQueue.clear()
      await (await this.ready).close()
    }, 'knowledge-base: close')
  }

  /**
   * List every entry, most recently updated first.
   * @returns Entries, the categories they resolve through, and the read time.
   */
  @Remote('list')
  async list(): Promise<KnowledgeBaseSnapshot> {
    const domain = await this.ready
    const names = categoryNames(domain)
    const entries = [...domain.table('entries').entries()].map(([, entry]) => toEntry(entry, names))
      .toSorted((left, right) => right.updatedAt - left.updatedAt)
    return {
      entries,
      categories: readCategories(domain, countEntriesByCategory(entries)),
      refreshedAt: Date.now(),
    }
  }

  /**
   * Search the entries a caller may see, best matches first. In-process only:
   * the page filters locally, and the tool layer owns scope resolution.
   *
   * When every candidate scores only one content occurrence, the keyword order
   * carries no signal and the organize model orders the top candidates instead.
   * A rerank failure keeps the keyword order.
   *
   * A mounted embedding provider adds the cosine term, so a paraphrase with no
   * literal overlap can still reach its entry. Without one — not installed, not
   * downloaded yet, or a failed call — the query is not embedded and the result
   * is the keyword order. Search never waits on a model and never fails because
   * of one.
   * @param query - Case-insensitive needle; empty keeps every visible entry.
   * @param options - Allowed scopes, optional category filter, and result limit.
   * @returns Ranked hits and the pre-limit match count.
   */
  async search(query: string, options: KnowledgeBaseSearchOptions): Promise<KnowledgeBaseSearchResult> {
    const domain = await this.ready
    const names = categoryNames(domain)
    const stored = [...domain.table('entries').entries()].map(([, entry]) => entry)
    const entries = stored.map(entry => toEntry(entry, names))
    const ranking = await this.hybridRanking(query, stored, embeddingRows(domain))
    const result = searchEntries(entries, query, options, ranking)
    const hits = await this.rerankHits(query, result.hits, options)
    return hits === result.hits ? result : { hits, total: result.total }
  }

  /**
   * Resolve this search's ranking weights and, when they matter, the cosine of
   * the query against every entry with a current vector row.
   * @param query - The search needle; an empty query is not embedded.
   * @param stored - Entries the caller may read.
   * @param rows - Stored vector rows by entry id.
   * @returns Ranking to hand to `searchEntries`; `similarities` is absent whenever the query was not embedded.
   */
  private async hybridRanking(
    query: string,
    stored: readonly StoredKnowledgeBaseEntry[],
    rows: ReadonlyMap<string, StoredKnowledgeBaseEmbedding>,
  ): Promise<KnowledgeBaseHybridRanking> {
    const identity = this.embeddingProvider()
    if (query === '' || identity === undefined || this.ranking.vectorWeight === 0) {
      return { ...this.ranking, similarities: undefined }
    }
    try {
      const { vectors } = await identity.provider.embed({ texts: [query] })
      const vector = vectors[0]
      if (vector === undefined) {
        this.ctx.logger.warn('knowledge-base: query embedding returned no vector')
        return { ...this.ranking, similarities: undefined }
      }
      return {
        ...this.ranking,
        similarities: querySimilarities(vector, stored, rows, identity.model, identity.provider.maxInputChars),
      }
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge-base: query embedding failed: ${String(error)}`)
      return { ...this.ranking, similarities: undefined }
    }
  }

  /**
   * Embedding provider and the model it serves now. Read per call: `embedding`
   * is deliberately absent from `static inject`, so a profile without a local
   * provider still starts, and a provider that mounts later or is tearing down
   * must not decide the shape of a result.
   * @returns Provider plus model identity, or `undefined` when semantic ranking
   * is unavailable — not installed, absent, pending download, or failed.
   */
  private embeddingProvider(): EmbeddingIdentity | undefined {
    const provider = this.ctx.get('embedding')
    if (provider === undefined) return undefined
    const availability = provider.status()
    return availability.state === 'ready' ? { provider, model: availability.model } : undefined
  }

  /**
   * Provider a backfill may use before it reports ready. Startup runs milliseconds
   * after the local provider mounts, while its weights are still downloading, and
   * that provider's `embed` joins the preparation already in flight, so waiting is
   * what keeps the race from dropping every vector. `search` keeps using
   * {@link embeddingProvider}, because a keystroke must not wait for weights.
   * @returns Provider plus the model it will serve, or `undefined` when no
   * provider is mounted or it reported a failure that no call can fix.
   */
  private backfillIdentity(): EmbeddingIdentity | undefined {
    const provider = this.ctx.get('embedding')
    if (provider === undefined) return undefined
    const availability = provider.status()
    if (availability.state === 'absent' || availability.state === 'failed') return undefined
    return { provider, model: availability.state === 'ready' ? availability.model : provider.model }
  }

  /**
   * Embed every entry with no vector row, or with one the current model did not
   * produce, in batches. Runs once after the startup organization pass, and again
   * on an explicit organize pass; it is the only pass that can spend many calls.
   * A batch that fails is logged and skipped, so one bad entry cannot stall the
   * rest, and unchanged entries cost nothing. A pending provider is waited for
   * rather than skipped, so a slow first download still yields vectors.
   * @param domain - Open knowledge base domain.
   * @returns Resolves once every batch has been attempted.
   */
  private async backfillEmbeddings(domain: Domain<typeof knowledgeBaseDomain>): Promise<void> {
    const identity = this.backfillIdentity()
    if (identity === undefined) return
    const table = domain.table('embeddings')
    const targets: EmbeddingTarget[] = []
    for (const [, stored] of [...domain.table('entries').entries()]) {
      const text = embeddingInput(stored, identity.provider.maxInputChars)
      const contentHash = embeddingContentHash(text)
      const row = table.get(stored.id)
      if (row !== undefined && !embeddingIsStale(row, identity.model, contentHash)) continue
      targets.push({ id: stored.id, text, contentHash })
    }
    if (targets.length === 0) return
    let embedded = 0
    for (let start = 0; start < targets.length; start += EMBEDDING_BATCH_SIZE) {
      embedded += await this.embedBatch(
        domain,
        identity,
        targets.slice(start, start + EMBEDDING_BATCH_SIZE),
      )
    }
    this.ctx.logger.info(
      `knowledge-base: embedding backfill wrote ${embedded} of ${targets.length} vectors with `
      + `${identity.model.name}@${identity.model.revision}`,
    )
  }

  /**
   * Embed one batch and store a row per entry. Failures are logged, never thrown:
   * a missing vector only costs semantic ranking for those entries. A vector whose
   * length disagrees with the model's declared dimensionality is logged and left
   * unrowed, so a later pass retries it instead of keeping an unusable vector.
   * @param domain - Open knowledge base domain whose embedding table is written.
   * @param identity - Provider and model identity to record on each row.
   * @param targets - Entries awaiting a vector.
   * @returns How many rows were written.
   */
  private async embedBatch(
    domain: Domain<typeof knowledgeBaseDomain>,
    identity: EmbeddingIdentity,
    targets: readonly EmbeddingTarget[],
  ): Promise<number> {
    const table = domain.table('embeddings')
    let vectors: readonly EmbeddingVector[]
    try {
      vectors = (await identity.provider.embed({ texts: targets.map(target => target.text) })).vectors
    } catch (error: unknown) {
      this.ctx.logger.warn(
        `knowledge-base: embedding ${targets.length} entries failed: ${String(error)}`,
      )
      return 0
    }
    if (vectors.length !== targets.length) {
      this.ctx.logger.warn(
        `knowledge-base: embedding returned ${vectors.length} vectors for ${targets.length} entries`,
      )
      return 0
    }
    const embeddedAt = Date.now()
    let written = 0
    for (const [index, target] of targets.entries()) {
      const vector = vectors[index]
      /* v8 ignore next 2 -- the length check above bounds every index */
      if (vector === undefined) continue
      if (vector.length !== identity.model.dimensions) {
        this.ctx.logger.warn(
          `knowledge-base: ${target.id} embedded at ${vector.length} dimensions, expected `
          + `${identity.model.dimensions} from ${identity.model.name}`,
        )
        continue
      }
      await table.put(target.id, embeddingRow(target, identity.model, vector, embeddedAt))
      written += 1
    }
    return written
  }

  /**
   * Give one just-written entry its current vector, so a create or update is
   * searchable semantically without waiting for a pass. Staleness is decided
   * against the stored row, so a category rename or tag cleanup costs no call.
   * @param domain - Open knowledge base domain.
   * @param entry - Entry the mutation stored.
   * @returns Resolves once the row is written, skipped, or its failure logged.
   */
  private async refreshEmbedding(
    domain: Domain<typeof knowledgeBaseDomain>,
    entry: KnowledgeBaseEntry,
  ): Promise<void> {
    const identity = this.embeddingProvider()
    if (identity === undefined) return
    const text = embeddingInput(entry, identity.provider.maxInputChars)
    const contentHash = embeddingContentHash(text)
    const row = domain.table('embeddings').get(entry.id)
    if (row !== undefined && !embeddingIsStale(row, identity.model, contentHash)) return
    await this.embedBatch(domain, identity, [{ id: entry.id, text, contentHash }])
  }

  /**
   * Reorder the weakly matched prefix of one result, if reranking applies.
   * @param query - The search needle; empty gives every entry score zero and is left alone.
   * @param hits - Hits in keyword order.
   * @param options - The caller's options; a named category set is an explicit ordering the model must not override.
   * @returns The hits to return — the same array when nothing changed.
   */
  private async rerankHits(
    query: string,
    hits: readonly KnowledgeBaseSearchHit[],
    options: KnowledgeBaseSearchOptions,
  ): Promise<readonly KnowledgeBaseSearchHit[]> {
    const settings = this.rerank
    if (settings === undefined || settings.candidates === 0) return hits
    if (query === '' || options.categories !== undefined) return hits
    const weak = hits.slice(0, settings.candidates)
    if (weak.length < 2 || weak.some(hit => hit.score > WEAK_MATCH_SCORE)) return hits
    let reordered: readonly KnowledgeBaseSearchHit[]
    try {
      reordered = await rerankHits(this.ctx, settings.model, { query, candidates: weak })
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge-base: search reranking failed: ${String(error)}`)
      return hits
    }
    return [...reordered, ...hits.slice(weak.length)]
  }

  /**
   * List the store's categories with the number of entries filed under each,
   * most-used first. The model-facing search tool reads this to offer the
   * caller a category filter it could not otherwise know.
   * @returns Every category with its entry count.
   */
  async categories(): Promise<KnowledgeBaseCategoryRecord[]> {
    const domain = await this.ready
    const names = categoryNames(domain)
    const entries = [...domain.table('entries').entries()].map(([, entry]) => toEntry(entry, names))
    return readCategories(domain, countEntriesByCategory(entries))
  }

  /**
   * Create one entry.
   * @param request - Title, body, tags, and optional category name.
   * @returns The stored entry or a structured failure.
   */
  @Remote('create')
  async create(request: KnowledgeBaseCreateRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const fields = normalize(request)
    if ('ok' in fields) return fields
    const category = await this.resolveCategory(domain, fields.categoryName)
    const now = Date.now()
    const entry: KnowledgeBaseEntry = {
      id: randomUUID(),
      ...fields,
      aliases: [],
      source: 'user',
      originSessionIds: [],
      confidence: deriveConfidence('user', now),
      lastVerifiedAt: now,
      projectId: null,
      scopeReason: null,
      category,
      categoryName: categoryNames(domain).get(category) ?? category,
      createdAt: now,
      updatedAt: now,
    }
    await domain.table('entries').put(entry.id, storeEntry(entry))
    await this.refreshEmbedding(domain, entry)
    return { ok: true, entry }
  }

  /**
   * Replace one entry's editable fields.
   * @param request - Entry id plus the new title, body, tags, and optional category name.
   * @returns The updated entry or a structured failure.
   */
  @Remote('update')
  async update(request: KnowledgeBaseUpdateRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const table = domain.table('entries')
    const current = table.get(request.id)
    if (!current) {
      return { ok: false, code: 'not-found', message: `knowledge entry ${request.id} does not exist` }
    }
    const fields = normalize({ ...request, scope: request.scope ?? parseScope(current.scope) })
    if ('ok' in fields) return fields
    const category = request.category === undefined
      ? resolveStoredCategory(current, categoryNames(domain))
      : await this.resolveCategory(domain, fields.categoryName)
    const now = Date.now()
    const currentScope = parseScope(current.scope)
    const entry: KnowledgeBaseEntry = {
      id: current.id,
      title: fields.title,
      content: fields.content,
      tags: fields.tags,
      aliases: cleanAliases(current.aliases),
      scope: fields.scope,
      source: 'user',
      originSessionIds: current.originSessionIds ?? [],
      confidence: deriveConfidence('user', now),
      lastVerifiedAt: now,
      projectId: current.projectId ?? null,
      scopeReason: encodeScope(currentScope) === encodeScope(fields.scope)
        ? current.scopeReason ?? null
        : null,
      category,
      categoryName: categoryNames(domain).get(category) ?? category,
      createdAt: current.createdAt,
      updatedAt: now,
    }
    await table.put(entry.id, storeEntry(entry))
    await this.refreshEmbedding(domain, entry)
    return { ok: true, entry }
  }

  /**
   * Delete one entry.
   * @param request - Entry id.
   * @returns Success or a structured failure.
   */
  @Remote('removeEntry')
  async removeEntry(request: KnowledgeBaseIdRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const table = domain.table('entries')
    if (!table.get(request.id)) {
      return { ok: false, code: 'not-found', message: `knowledge entry ${request.id} does not exist` }
    }
    await table.delete(request.id)
    await domain.table('embeddings').delete(request.id)
    return { ok: true }
  }

  /**
   * Record that the user confirmed one entry is still correct. The entry keeps
   * its id, body, and source; only the verification instant moves forward, which
   * raises its derived confidence so a stale rival loses the injection slot.
   * @param request - Entry id.
   * @returns The updated entry or a structured failure.
   */
  @Remote('verify')
  async verify(request: KnowledgeBaseIdRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const table = domain.table('entries')
    const current = table.get(request.id)
    if (!current) {
      return { ok: false, code: 'not-found', message: `knowledge entry ${request.id} does not exist` }
    }
    const stored: StoredKnowledgeBaseEntry = { ...current, lastVerifiedAt: Date.now() }
    await table.put(request.id, stored)
    return { ok: true, entry: toEntry(stored, categoryNames(domain)) }
  }

  /**
   * Move every entry from one category to another and drop the emptied one.
   * An open set needs this: once names come from the model, the same idea can
   * be filed under two names, and renaming cannot repair that alone.
   * @param request - Category to empty and the category that keeps its entries.
   * @returns Success, or a failure when either category is unknown.
   */
  @Remote('mergeCategory')
  async mergeCategory(request: KnowledgeBaseMergeCategoryRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const table = domain.table('categories')
    for (const id of [request.from, request.to]) {
      if (table.get(id) === undefined) {
        return { ok: false, code: 'not-found', message: `category ${id} does not exist` }
      }
    }
    if (request.from !== request.to) {
      await reassignEntries(domain, request.from, request.to)
      await table.delete(request.from)
    }
    return { ok: true }
  }

  /**
   * Rename one category. The id survives, so entries keep their filing; a name
   * that normalizes to another category's name is rejected rather than merged.
   * @param request - Category id and its new display name.
   * @returns Success, or a failure when the category is unknown, the name is empty or too long, or another category already uses it.
   */
  @Remote('renameCategory')
  async renameCategory(request: KnowledgeBaseRenameCategoryRequest): Promise<KnowledgeBaseMutationResult> {
    const domain = await this.ready
    const table = domain.table('categories')
    const current = table.get(request.id)
    if (current === undefined) {
      return { ok: false, code: 'not-found', message: `category ${request.id} does not exist` }
    }
    const name = request.name.trim()
    if (name === '' || name.length > MAX_CATEGORY_NAME_LENGTH) {
      return {
        ok: false,
        code: 'invalid',
        message: `category name must be 1 to ${MAX_CATEGORY_NAME_LENGTH} characters`,
      }
    }
    const normalized = normalizeCategoryName(name)
    for (const [id, record] of table.entries()) {
      if (id !== request.id && record.normalized === normalized) {
        return {
          ok: false,
          code: 'invalid',
          message: `category "${record.name}" already uses that name; merge them instead`,
        }
      }
    }
    await table.put(request.id, { ...current, name, normalized, updatedAt: Date.now() })
    return { ok: true }
  }

  /**
   * Capture recent conversations and normalize stored entries now: extract
   * durable facts from conversations this pass has never captured, re-derive
   * entries still filed under the default category, fold a category set above
   * `maxCategories` down to that limit, clean tags, and remove entries
   * that duplicate another entry's category, scope, title, and body. A person
   * asked for this pass, so it skips an already captured conversation without
   * reading its transcript and ignores the automatic per-hour call cap.
   * @returns Counts describing the pass.
   */
  @Remote('organize')
  async organize(): Promise<KnowledgeBaseOrganizeResult> {
    const domain = await this.ready
    const capture = await this.captureSessions(domain, {
      limit: MAX_SCANNED_SESSIONS,
      explicit: true,
      skipHandled: true,
    })
    const reclassified = await this.reclassifyEntries(domain)
    const consolidated = await this.consolidateCategories(domain)
    const organized = await this.organizeDomain(domain)
    await this.backfillEmbeddings(domain)
    if (this.organizeModel !== undefined) {
      this.ctx.logger.info(
        `knowledge-base: organize pass used ${this.organizeModel.provider}/${this.organizeModel.model}: `
        + `${capture.captured} captured, ${capture.created} entries, ${capture.redacted} redacted, `
        + `${capture.failed} failed, ${reclassified} reclassified, ${consolidated} categories merged`,
      )
    }
    return {
      ...organized,
      conversationsChecked: capture.conversationsChecked,
      conversationsHandled: capture.conversationsHandled,
      imported: capture.captured,
      entriesCreated: capture.created,
      skipped: capture.skipped,
      deferred: capture.deferred,
      degraded: capture.failed,
      redacted: capture.redacted,
      reclassified,
      consolidated,
    }
  }

  /**
   * Suggest near-duplicate entries: pairs in one scope whose stored vectors
   * reach `semanticThreshold`. Reads rows only, so it never spends a model call
   * and answers the same way whether or not a provider is mounted now. Nothing
   * is merged or deleted; the exact-duplicate pass in `organize` remains the only
   * removal, and this is the fuzzy complement the page can offer as a proposal.
   * @returns Suggested pairs, strongest similarity first.
   */
  @Remote('findDuplicates')
  async findDuplicates(): Promise<KnowledgeBaseDuplicateGroup[]> {
    const domain = await this.ready
    return duplicateGroups(
      [...domain.table('entries').entries()].map(([, stored]) => stored),
      embeddingRows(domain),
      this.ranking.semanticThreshold,
      Date.now(),
    )
  }

  /**
   * Capture now, without waiting for a turn to end.
   * @param request - One session id, or nothing to scan the most recent conversations;
   * `force` re-judges a conversation whose content has not changed.
   * @returns Counts describing the pass.
   */
  @Remote('capture')
  async captureNow(request: KnowledgeBaseCaptureRequest): Promise<KnowledgeBaseCaptureResult> {
    const domain = await this.ready
    const sessionId = request.sessionId
    const force = request.force === true
    return this.captureSessions(
      domain,
      sessionId === undefined
        ? { limit: MAX_SCANNED_SESSIONS, force, explicit: true }
        : { sessionIds: [sessionId], limit: 1, force, explicit: true },
    )
  }

  /**
   * Schedule a capture of one conversation once its turn has been quiet for
   * `captureDebounceMs`. A later turn in the same conversation restarts the
   * timer, so a burst of turns costs one capture call instead of one per turn.
   * @param settings - Resolved capture model and debounce window.
   * @param sessionId - Session whose turn just ended.
   */
  private scheduleCapture(settings: CaptureSettings, sessionId: string): void {
    const pending = this.captureTimers.get(sessionId)
    if (pending !== undefined) clearTimeout(pending)
    const timer = setTimeout(() => {
      this.captureTimers.delete(sessionId)
      void this.runCapturePass({ sessionIds: [sessionId], limit: 1 })
    }, settings.debounceMs)
    timer.unref()
    this.captureTimers.set(sessionId, timer)
  }

  /**
   * Run one pass and log its failure. Background callers (a debounce timer, the
   * queue drain interval) have no caller to reject, and one failed pass must
   * not cancel later ones.
   * @param targets - Conversations to inspect and the model-call budget.
   */
  private async runCapturePass(targets: CaptureTargets): Promise<void> {
    try {
      await this.captureSessions(await this.ready, targets)
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge-base: capture pass failed: ${String(error)}`)
    }
  }

  /** Capture the conversations a budget or pass limit deferred, if any are queued. */
  private async drainCaptureQueue(): Promise<void> {
    if (this.captureQueue.size === 0 || this.capturing) return
    const sessionIds = [...this.captureQueue]
    this.captureQueue.clear()
    await this.runCapturePass({ sessionIds, limit: sessionIds.length })
  }

  /**
   * Run one capture pass over the selected conversations.
   *
   * Each conversation costs at most one model call, and only when its content
   * digest changed since the last pass judged it. A conversation the budget
   * cannot afford is queued, not dropped.
   * @param domain - Open knowledge base domain.
   * @param targets - Conversations to inspect and the model-call budget.
   * @returns Counts describing the pass.
   */
  private async captureSessions(
    domain: Domain<typeof knowledgeBaseDomain>,
    targets: CaptureTargets,
  ): Promise<KnowledgeBaseCaptureResult> {
    const settings = this.capture
    const query = this.ctx.get('sessionQuery')
    const result = {
      captured: 0,
      created: 0,
      redacted: 0,
      unchanged: 0,
      skipped: [] as KnowledgeBaseCaptureSkip[],
      deferred: 0,
      failed: 0,
      capturedAt: Date.now(),
      conversationsChecked: 0,
      conversationsHandled: 0,
    }
    if (settings === undefined || query === undefined) return result
    if (this.capturing) return result
    this.capturing = true
    try {
      const records = await this.selectCaptureRecords(query, settings, targets)
      if (records.length === 0) return result
      await this.pruneCaptureUsage(domain)
      const captures = domain.table('captures')
      // A person-requested organize pass leaves out conversations that were
      // already handled: reading a transcript is the expensive part, and an
      // unchanged conversation would only confirm the digest it stored. A failed
      // or suppressed conversation is still revisited.
      const eligible = targets.skipHandled === true
        ? records.filter((record) => {
          const previous = captures.get(record.header.id)
          return previous === undefined || previous.suppressed || previous.lastError !== ''
        })
        : records
      result.conversationsHandled = records.length - eligible.length
      result.unchanged += result.conversationsHandled
      const pending = eligible.slice(0, MAX_SCANNED_SESSIONS)
      result.conversationsChecked = pending.length
      if (pending.length === 0) return result
      const titles = await this.readSessionTitles(query, pending)
      let spent = 0
      for (const record of pending) {
        const sessionId = record.header.id
        const storedTitle = titles.get(sessionId) ?? ''
        if (spent >= targets.limit) {
          this.captureQueue.add(sessionId)
          result.deferred += 1
          continue
        }
        const previous = captures.get(sessionId)
        let view: ConversationView
        try {
          view = buildConversationView((await query.readSession(sessionId)).events)
        } catch (error: unknown) {
          this.ctx.logger.warn(`knowledge-base: cannot read session ${sessionId}: ${String(error)}`)
          result.skipped.push({
            sessionId,
            title: storedTitle,
            code: 'unreadable',
            reason: 'its log could not be read',
          })
          continue
        }
        if (view.transcript === '') {
          result.skipped.push({
            sessionId,
            title: storedTitle,
            code: 'no-user-text',
            reason: 'it holds no user text',
          })
          continue
        }
        const fresh = previous !== undefined && previous.digest === view.digest
        const forced = targets.force === true
        if (!forced && fresh && (previous.suppressed || previous.lastError === '')) {
          result.unchanged += 1
          continue
        }
        // A person-requested pass retries a conversation whose automatic
        // attempts ran out; automatic passes leave it until its text changes.
        if (!forced && targets.explicit !== true && fresh && previous.attempts >= settings.maxAttempts) {
          result.skipped.push({
            sessionId,
            title: storedTitle,
            code: 'failed-too-often',
            reason: `capture failed ${previous.attempts} times; it is retried once the conversation changes`,
          })
          continue
        }
        const attempts = fresh && !forced ? previous.attempts : 0
        if (view.textChars < settings.minChars || !view.hasAssistantText) {
          await captures.put(sessionId, {
            sessionId,
            title: storedTitle,
            digest: view.digest,
            slots: previous?.slots ?? [],
            attempts,
            lastError: '',
            suppressed: true,
            capturedAt: Date.now(),
          })
          result.skipped.push({
            sessionId,
            title: storedTitle,
            code: view.hasAssistantText ? 'too-short' : 'no-assistant-reply',
            reason: view.hasAssistantText
              ? `it holds less than ${settings.minChars} characters of user text`
              : 'no assistant reply was recorded',
          })
          continue
        }
        if (!await this.consumeCaptureBudget(domain, settings, targets.explicit !== true)) {
          this.captureQueue.add(sessionId)
          result.deferred += 1
          continue
        }
        spent += 1
        try {
          const plan = await planCapture(this.ctx, settings.model, {
            storedTitle,
            transcript: view.transcript,
            inventory: categoryInventory(domain),
            captured: captureHints(previous),
            maxItems: settings.maxItems,
            maxAliases: settings.maxAliases,
          })
          const written = await this.applyCapturePlan(
            domain,
            record,
            view,
            plan,
            previous,
            storedTitle,
            settings.maxAliases,
          )
          result.created += written.created
          result.redacted += written.redacted
          result.captured += 1
        } catch (error: unknown) {
          result.failed += 1
          this.ctx.logger.warn(`knowledge-base: capture for session ${sessionId} failed: ${String(error)}`)
          await captures.put(sessionId, {
            sessionId,
            title: storedTitle,
            digest: view.digest,
            slots: previous?.slots ?? [],
            attempts: attempts + 1,
            lastError: String(error),
            suppressed: false,
            capturedAt: Date.now(),
          })
        }
      }
      result.capturedAt = Date.now()
      if (result.created > 0) this.ctx.emit('knowledge-base/changed')
      return result
    } finally {
      this.capturing = false
    }
  }

  /**
   * Adopt conversations an earlier version imported before the `captures` table
   * existed, so the first pass after an upgrade finds them already captured
   * instead of re-importing every conversation and duplicating it.
   *
   * Each conversation is keyed by the session ids its entries carry and gets a
   * record holding the conversation's current digest, so the pass that follows
   * reads it as unchanged. Adoption runs before the first capture pass and is
   * idempotent: a conversation that already has a record is left untouched, so a
   * second run writes nothing.
   * @param domain - Open knowledge base domain.
   */
  private async adoptConversationCaptures(
    domain: Domain<typeof knowledgeBaseDomain>,
  ): Promise<void> {
    if (this.capture === undefined) return
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return
    const captures = domain.table('captures')
    const origins = conversationOrigins(
      [...domain.table('entries').entries()].map(([, stored]) => stored),
    )
    for (const record of await query.listSessions()) {
      const sessionId = record.header.id
      const slots = origins.get(sessionId)
      if (slots === undefined) continue
      if (captures.get(sessionId) !== undefined) continue
      let view: ConversationView
      try {
        view = buildConversationView((await query.readSession(sessionId)).events)
      } catch (error: unknown) {
        this.ctx.logger.warn(`knowledge-base: cannot adopt session ${sessionId}: ${String(error)}`)
        continue
      }
      await captures.put(sessionId, {
        sessionId,
        title: '',
        digest: view.digest,
        slots,
        attempts: 0,
        lastError: '',
        suppressed: false,
        capturedAt: Date.now(),
      })
    }
  }

  /**
   * @param query - Session catalogue.
   * @param settings - Resolved capture model and its scan bounds.
   * @param targets - Requested ids or a scan of the most recent root sessions.
   * @returns Records this pass may capture, most recent first.
   */
  private async selectCaptureRecords(
    query: SessionQueryEngine,
    settings: CaptureSettings,
    targets: CaptureTargets,
  ): Promise<SessionRecord[]> {
    const records = (await query.listSessions())
      .filter(record => settings.subagents || record.header.origin !== 'subagent')
      .filter(record => !record.header.isSeeded)
    if (targets.sessionIds === undefined) return records.slice(0, MAX_SCANNED_SESSIONS)
    const wanted = new Set(targets.sessionIds)
    return records.filter(record => wanted.has(record.header.id))
  }

  /**
   * @param query - Session catalogue.
   * @param records - Conversations this pass will capture.
   * @returns Stored title per session id; empty titles are omitted.
   */
  private async readSessionTitles(
    query: SessionQueryEngine,
    records: readonly SessionRecord[],
  ): Promise<Map<string, string>> {
    const titles = new Map<string, string>()
    try {
      const results = await query.readTitleSnapshots(records.map(record => record.header.id))
      for (const result of results) {
        const stored = result.status === 'fulfilled' ? result.value.title?.title.trim() ?? '' : ''
        if (stored !== '') titles.set(result.sessionId, stored)
      }
    } catch (error: unknown) {
      // Titles only name the source conversation; capture runs without them.
      this.ctx.logger.warn(`knowledge-base: cannot read session titles: ${String(error)}`)
    }
    return titles
  }

  /**
   * Persist one capture plan. An existing slot whose entry still exists is left
   * alone, so a user edit survives every later pass; a slot whose entry was
   * deleted is recreated under the same identity.
   *
   * The Host, not the model, decides the final scope: only a stated preference
   * that the model explicitly marks global leaves the project, and everything
   * else stays in the workspace resolved from the session. The model's reason is
   * stored so the page can explain the filing.
   * @param domain - Open knowledge base domain.
   * @param record - Session the plan came from.
   * @param view - Conversation digest the plan judged.
   * @param plan - Items to write.
   * @param previous - Capture bookkeeping of the earlier pass, if any.
   * @param storedTitle - Stored session title, may be empty.
   * @param maxAliases - Most aliases one item may store, from the configuration.
   * @returns How many entries were created and how many items had a secret redacted.
   */
  private async applyCapturePlan(
    domain: Domain<typeof knowledgeBaseDomain>,
    record: SessionRecord,
    view: ConversationView,
    plan: CapturePlan,
    previous: StoredCapture | undefined,
    storedTitle: string,
    maxAliases: number,
  ): Promise<{ created: number; redacted: number }> {
    const table = domain.table('entries')
    const slots = new Map<string, StoredCaptureSlot>(
      (previous?.slots ?? []).map(slot => [slot.slot, slot]),
    )
    const project = await this.resolveSessionProject(record.header.cwd)
    let created = 0
    let redacted = 0
    for (const item of plan.items) {
      const existing = slots.get(item.slot)
      if (existing !== undefined && table.get(existing.entryId) !== undefined) continue
      const now = Date.now()
      const id = randomUUID()
      const rawTags = [CONVERSATION_TAG, ...captureTags(item)]
      const title = redactSecrets(item.title)
      const content = redactSecrets(item.content)
      const tags = rawTags.map(tag => redactSecrets(tag))
      const aliases = item.aliases.map(alias => redactSecrets(alias))
      const itemRedacted = title !== item.title
        || content !== item.content
        || tags.some((tag, index) => tag !== rawTags[index])
        || aliases.some((alias, index) => alias !== item.aliases[index])
      if (itemRedacted) redacted += 1
      await table.put(id, {
        id,
        title,
        content,
        tags: cleanTags(tags),
        aliases: cleanAliases(aliases, maxAliases),
        category: await this.resolveModelCategory(domain, item.category),
        scope: encodeScope(this.captureScope(item, project.scope)),
        source: 'capture',
        originSessionIds: [record.header.id],
        projectId: project.projectId ?? undefined,
        scopeReason: item.scopeReason,
        createdAt: now,
        updatedAt: now,
      })
      slots.set(item.slot, { slot: item.slot, entryId: id, originalTitle: title })
      created += 1
    }
    await domain.table('captures').put(record.header.id, {
      sessionId: record.header.id,
      title: storedTitle,
      digest: view.digest,
      slots: [...slots.values()],
      attempts: 0,
      lastError: '',
      suppressed: !plan.remember,
      capturedAt: Date.now(),
    })
    return { created, redacted }
  }

  /**
   * @param item - Captured item whose scope the model suggested.
   * @param projectScope - Scope resolved from the session's working directory.
   * @returns The scope the Host files the item under: global only for a preference the model marks global, the session's project otherwise.
   */
  private captureScope(item: CaptureItem, projectScope: KnowledgeBaseScope): KnowledgeBaseScope {
    if (item.kind === 'preference' && item.scope === 'global') return USER_SCOPE
    return projectScope
  }

  /**
   * Spend one capture model call against the hourly and daily windows.
   * @param domain - Open knowledge base domain holding the counters.
   * @param settings - Resolved capture bounds.
   * @param enforce - Refuse the call when a window is spent; a person-requested
   * pass records the spend without refusing it.
   * @returns Whether the call may proceed.
   */
  private async consumeCaptureBudget(
    domain: Domain<typeof knowledgeBaseDomain>,
    settings: CaptureSettings,
    enforce: boolean,
  ): Promise<boolean> {
    const table = domain.table('capture_usage')
    const now = Date.now()
    // Keys become record file names, so the window separator must be path-safe.
    const hourKey = `hour-${Math.floor(now / HOUR_MS)}`
    const dayKey = `day-${Math.floor(now / DAY_MS)}`
    const hour = table.get(hourKey)?.count ?? 0
    const day = table.get(dayKey)?.count ?? 0
    if (enforce && (hour >= settings.maxCallsPerHour || day >= settings.maxCallsPerDay)) return false
    await table.put(hourKey, { key: hourKey, count: hour + 1, updatedAt: now })
    await table.put(dayKey, { key: dayKey, count: day + 1, updatedAt: now })
    return true
  }

  /**
   * Drop budget counters whose window has passed. Counters accumulate one row
   * per hour and per day, so without this the table grows forever.
   * @param domain - Open knowledge base domain holding the counters.
   */
  private async pruneCaptureUsage(domain: Domain<typeof knowledgeBaseDomain>): Promise<void> {
    const table = domain.table('capture_usage')
    const now = Date.now()
    const oldestHour = Math.floor(now / HOUR_MS) - CAPTURE_USAGE_HOUR_RETENTION
    const oldestDay = Math.floor(now / DAY_MS) - CAPTURE_USAGE_DAY_RETENTION
    for (const [key] of [...table.entries()]) {
      const window = Number(key.slice(key.indexOf('-') + 1))
      if (!Number.isSafeInteger(window)) continue
      const stale = key.startsWith('hour-')
        ? window < oldestHour
        : key.startsWith('day-') && window < oldestDay
      if (stale) await table.delete(key)
    }
  }

  /**
   * Register the automatic recall listener. Before the first step of a turn,
   * the service searches with the turn's incoming user text and injects the
   * best matches. The injection is a `user/message` with a `ContextFormed`
   * source, so what the model sees is exactly what the session log records.
   * @param ctx - Host context carrying the agent loop and the session event bus.
   */
  private registerRecall(ctx: Context): void {
    ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted || step !== 1) return decision
      const query = recallQuery(decision.messages)
      if (query.length < RECALL_MIN_QUERY_CHARS) return decision
      let text: string
      try {
        text = await this.recallText(agent, query)
      } catch (error: unknown) {
        // Recall is an optimization; a failed search must not block the turn.
        this.ctx.logger.warn(`knowledge-base: automatic recall failed: ${String(error)}`)
        return decision
      }
      if (text === '') return decision
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text }],
            source: {
              kind: 'dsh-knowledge-base-recall',
              form: 'snapshot',
              sections: [{ name: 'knowledge-base-recall', text }],
            },
          }),
        ],
      }
    })
  }

  /**
   * @param agent - Agent whose turn is starting.
   * @param query - The turn's incoming user text.
   * @returns The injection text, or an empty string when no visible entry matched.
   */
  private async recallText(agent: Agent, query: string): Promise<string> {
    const project = await this.resolveSessionProject(agent.session.header.cwd)
    const result = await this.search(query, {
      allowedScopes: [USER_SCOPE, project.scope],
      limit: this.recall.candidates,
    })
    const hits = result.hits.slice(0, this.recall.limit)
    if (hits.length === 0) return ''
    const lines = hits.map((hit, index) => {
      const date = new Date(hit.updatedAt).toISOString().slice(0, 10)
      const rival = hit.superseded ? ', possibly superseded by a newer entry' : ''
      return `${index + 1}. ${hit.title} [${hit.categoryName}] (updated ${date}${rival}) — ${hit.snippet}`
    })
    return 'Possibly relevant knowledge base entries from earlier work:\n'
      + `${lines.join('\n')}\n`
      + 'They may be outdated; verify before relying on them.'
  }

  /**
   * Resolve the scope and repository identity of one conversation from its
   * working directory. A registered workspace supplies its id; any other
   * directory keeps its own project scope keyed by that directory, so
   * conversations from different folders never share one memory group.
   * @param cwd - Session working directory, absent on older records.
   * @returns The resolved project scope and directory, or user scope with no directory.
   */
  private async resolveSessionProject(
    cwd: string | undefined,
  ): Promise<{ scope: KnowledgeBaseScope; projectId: string | null }> {
    if (cwd === undefined || cwd === '') return { scope: USER_SCOPE, projectId: null }
    const workspace = await this.ctx.workspaceRegistry.resolveByPath(cwd)
    if (workspace !== undefined) {
      return { scope: { kind: 'project', workspaceId: workspace.id }, projectId: workspace.path }
    }
    return { scope: directoryScope(cwd), projectId: cwd }
  }

  /**
   * Re-derive the category of entries still filed under the default category, so
   * entries that never got one — legacy rows, capture items over the category
   * limit, page writes that named no category — get a broad category of their own.
   * Entries already filed somewhere keep that category instead of spending a call
   * per organize pass. Failures skip the entry; the pass never fails.
   * @param domain - Open knowledge base domain.
   * @returns Number of entries whose category changed.
   */
  private async reclassifyEntries(
    domain: Domain<typeof knowledgeBaseDomain>,
  ): Promise<number> {
    if (this.organizeModel === undefined) return 0
    const table = domain.table('entries')
    const names = categoryNames(domain)
    const targets = [...table.entries()]
      .map(([id, stored]) => ({ id, stored, entry: toEntry(stored, names) }))
      .filter(target => target.entry.category === DEFAULT_KNOWLEDGE_BASE_CATEGORY)
      .toSorted((left, right) => right.stored.updatedAt - left.stored.updatedAt)
      .slice(0, this.organizeModel.maxReclassifyPerPass)
    let reclassified = 0
    for (const target of targets) {
      try {
        const name = await classifyEntry(this.ctx, this.organizeModel, {
          title: target.entry.title,
          content: target.entry.content,
          inventory: categoryInventory(domain),
        })
        const category = await this.resolveModelCategory(domain, name)
        if (category === target.entry.category) continue
        await table.put(target.id, { ...target.stored, category })
        reclassified += 1
      } catch (error: unknown) {
        this.ctx.logger.warn(`knowledge-base: cannot reclassify entry ${target.id}: ${String(error)}`)
      }
    }
    return reclassified
  }

  /**
   * Fold an oversized category set down to `maxCategories`. One model call maps the
   * narrowest categories to a broader one; a target only resolves to a category that
   * already exists, so consolidation never adds a name. Whatever the reply leaves
   * above the limit is folded into the default category, least-used names first and
   * custom names before seeded ones, so one pass always converges. A failed call
   * keeps that folding and never fails the pass.
   * @param domain - Open knowledge base domain.
   * @returns Number of categories merged away.
   */
  private async consolidateCategories(
    domain: Domain<typeof knowledgeBaseDomain>,
  ): Promise<number> {
    if (this.organizeModel === undefined) return 0
    const table = domain.table('entries')
    const inUse = (): KnowledgeBaseCategoryRecord[] => {
      const names = categoryNames(domain)
      const counts = countEntriesByCategory(
        [...table.entries()].map(([, stored]) => toEntry(stored, names)),
      )
      return readCategories(domain, counts).filter(record => record.entryCount > 0)
    }
    const records = inUse()
    const limit = this.maxCategories
    if (records.length <= limit) return 0
    const inventory = records.map(record => ({ name: record.name, entryCount: record.entryCount }))
    let mapping: ReadonlyMap<string, string> = new Map()
    try {
      mapping = await consolidateCategoryNames(this.ctx, this.organizeModel, inventory, limit)
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge-base: cannot consolidate categories: ${String(error)}`)
    }
    const narrowest = records
      .toSorted((left, right) =>
        Number(isSeededKnowledgeBaseCategory(left.id)) - Number(isSeededKnowledgeBaseCategory(right.id))
        || left.entryCount - right.entryCount
        || left.name.localeCompare(right.name))
    let merged = 0
    for (const record of narrowest) {
      const target = mapping.get(record.name)
      if (target === undefined) continue
      if (normalizeCategoryName(target) === normalizeCategoryName(record.name)) continue
      const targetId = await this.resolveCategory(domain, target, false)
      if (targetId === record.id) continue
      await reassignEntries(domain, record.id, targetId)
      merged += 1
    }
    const victims = inUse()
      .filter(record => record.id !== DEFAULT_KNOWLEDGE_BASE_CATEGORY)
      .toSorted((left, right) =>
        Number(isSeededKnowledgeBaseCategory(left.id)) - Number(isSeededKnowledgeBaseCategory(right.id))
        || left.entryCount - right.entryCount
        || left.name.localeCompare(right.name))
    for (const victim of victims) {
      if (inUse().length <= limit) break
      await reassignEntries(domain, victim.id, DEFAULT_KNOWLEDGE_BASE_CATEGORY)
      merged += 1
    }
    return merged
  }

  /**
   * Seed the category records the closed set used to hold, once per store.
   *
   * The seed runs only while no category exists, so it doubles as the upgrade
   * step for a store written before categories were data: stored entries name
   * one of these ids, and each needs its record to resolve. Deleting one later
   * is a user decision and is not undone on the next start.
   * @param domain - Open knowledge base domain.
   */
  private async seedCategories(domain: Domain<typeof knowledgeBaseDomain>): Promise<void> {
    const table = domain.table('categories')
    if ([...table.entries()].length > 0) return
    const now = Date.now()
    for (const id of SEEDED_KNOWLEDGE_BASE_CATEGORIES) {
      await table.put(id, { id, name: id, normalized: normalizeCategoryName(id), createdAt: now, updatedAt: now })
    }
  }

  /**
   * Resolve a category display name to its id, creating the record on first use.
   * A name that normalizes to one of the seeded dimension ids resolves to that
   * id even after a rename, so a Client written against the closed set keeps
   * filing entries where it always did.
   * @param domain - Open knowledge base domain.
   * @param name - Category name to file under; absent means the default category.
   * @param allowNew - Whether a name no category holds may create one. A page write
   * keeps the name a person typed; a model proposal goes through
   * `resolveModelCategory`, which creates only while the limit leaves room.
   * @returns The category id to store.
   */
  private async resolveCategory(
    domain: Domain<typeof knowledgeBaseDomain>,
    name: string | undefined,
    allowNew = true,
  ): Promise<string> {
    if (name === undefined) return DEFAULT_KNOWLEDGE_BASE_CATEGORY
    const table = domain.table('categories')
    const trimmed = name.trim()
    const normalized = normalizeCategoryName(trimmed)
    if (isSeededKnowledgeBaseCategory(normalized) && table.get(normalized) !== undefined) return normalized
    for (const [id, record] of table.entries()) {
      if (record.normalized === normalized) return id
    }
    if (!allowNew) return DEFAULT_KNOWLEDGE_BASE_CATEGORY
    const now = Date.now()
    const id = randomUUID()
    await table.put(id, { id, name: trimmed, normalized, createdAt: now, updatedAt: now })
    return id
  }

  /**
   * Resolve one model-proposed category name.
   *
   * A name a stored category already holds is reused, which is what keeps a pass
   * from inventing a near-duplicate of a category the prompt showed it. A genuinely
   * new name is accepted only while the categories in use stay under `maxCategories`;
   * past that the entry waits in the default category for the consolidation step.
   * @param domain - Open knowledge base domain.
   * @param name - Category name the model returned.
   * @returns The category id to file the entry under.
   */
  private async resolveModelCategory(
    domain: Domain<typeof knowledgeBaseDomain>,
    name: string,
  ): Promise<string> {
    const existing = await this.resolveCategory(domain, name, false)
    if (existing !== DEFAULT_KNOWLEDGE_BASE_CATEGORY || name.trim() === '') return existing
    if (categoriesInUse(domain) >= this.maxCategories) return DEFAULT_KNOWLEDGE_BASE_CATEGORY
    return this.resolveCategory(domain, name, true)
  }

  /** Apply the same normalization the automatic startup pass performs. */
  private async organizeDomain(
    domain: Domain<typeof knowledgeBaseDomain>,
  ): Promise<
    Omit<
      KnowledgeBaseOrganizeResult,
      | 'imported' | 'entriesCreated' | 'skipped' | 'deferred' | 'degraded' | 'redacted' | 'reclassified'
      | 'consolidated' | 'conversationsChecked' | 'conversationsHandled'
    >
  > {
    const table = domain.table('entries')
    const names = categoryNames(domain)
    const rows = [...table.entries()]
      .toSorted((left, right) => right[1].updatedAt - left[1].updatedAt)
    const kept = new Set<string>()
    let categorized = 0
    let tagsNormalized = 0
    let duplicatesRemoved = 0
    for (const [id, stored] of rows) {
      const entry = toEntry(stored, names)
      const signature =
        `${entry.category}\u0000${encodeScope(entry.scope)}\u0000${entry.title.toLowerCase()}\u0000${entry.content}`
      if (kept.has(signature)) {
        await table.delete(id)
        await domain.table('embeddings').delete(id)
        duplicatesRemoved += 1
        continue
      }
      kept.add(signature)
      const categoryChanged = stored.category !== entry.category
      const tagsChanged = !sameTags(stored.tags, entry.tags)
      const aliasesChanged = !sameTags(stored.aliases ?? [], entry.aliases)
      if (!categoryChanged && !tagsChanged && !aliasesChanged) continue
      if (categoryChanged) categorized += 1
      if (tagsChanged) tagsNormalized += 1
      await table.put(id, storeEntry(entry))
    }
    await this.pruneEmptyCategories(domain)
    return {
      scanned: rows.length,
      categorized,
      tagsNormalized,
      duplicatesRemoved,
      organizedAt: Date.now(),
    }
  }

  /**
   * Delete category records no entry references, so the inventory a later
   * prompt reads and the page's category list hold only categories in use. The
   * seeded ids stay because shipped data and Clients still name them.
   * @param domain - Open knowledge base domain.
   */
  private async pruneEmptyCategories(domain: Domain<typeof knowledgeBaseDomain>): Promise<void> {
    const used = new Set([...domain.table('entries').entries()].map(([, stored]) => stored.category))
    const table = domain.table('categories')
    for (const [id] of [...table.entries()]) {
      if (used.has(id) || isSeededKnowledgeBaseCategory(id)) continue
      await table.delete(id)
    }
  }
}

/**
 * @param previous - Capture bookkeeping of the earlier pass, if any.
 * @returns The slots the capture model must reuse verbatim, with their titles.
 */
function captureHints(previous: StoredCapture | undefined): CapturedSlotHint[] {
  return (previous?.slots ?? []).map(slot => ({ slot: slot.slot, title: slot.originalTitle }))
}

/**
 * Tags a captured item contributes besides the conversation tag. A tag longer
 * than the store allows is dropped rather than rejected, because it is model
 * output, not user input.
 * @param item - One captured item.
 * @returns Tags to store on the entry.
 */
function captureTags(item: { readonly tags: readonly string[] }): string[] {
  const tags: string[] = []
  for (const value of item.tags) {
    const tag = value.trim()
    if (tag === '' || tag.length > MAX_TAG_LENGTH) continue
    tags.push(tag)
  }
  return tags
}

/**
 * @param messages - Messages the step proposes to admit.
 * @returns Text of the last real user message, or an empty string when the step carries none.
 */
function recallQuery(messages: readonly UserMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined || message.source.kind !== 'user') continue
    const parts: string[] = []
    for (const block of message.content) {
      if (block.type === 'text') parts.push(block.text.trim())
    }
    const text = parts.join('\n').trim()
    if (text !== '') return text
  }
  return ''
}

/**
 * Read every stored vector row by the entry it belongs to. Entries and rows are
 * both small enough to hold at once, and ranking needs the whole set.
 * @param domain - Open knowledge base domain.
 * @returns Rows keyed by entry id.
 */
function embeddingRows(domain: Domain<typeof knowledgeBaseDomain>): Map<string, StoredKnowledgeBaseEmbedding> {
  return new Map([...domain.table('embeddings').entries()].map(([, row]) => [row.entryId, row]))
}

/**
 * Project a stored record onto the wire type, repairing data written before
 * categories became a table and normalized tags written by older versions.
 * @param stored - Record read from the domain.
 * @param names - Category id to display name for the current store.
 * @returns The entry the page receives.
 */
function toEntry(
  stored: StoredKnowledgeBaseEntry,
  names: ReadonlyMap<string, string>,
): KnowledgeBaseEntry {
  const title = stored.title.trim()
  const category = resolveStoredCategory(stored, names)
  const source: KnowledgeBaseEntrySource = stored.source === 'user' ? 'user' : 'capture'
  const lastVerifiedAt = stored.lastVerifiedAt ?? null
  return {
    id: stored.id,
    title: title === '' ? stored.title : title,
    content: stored.content,
    tags: cleanTags(stored.tags),
    aliases: cleanAliases(stored.aliases),
    category,
    categoryName: names.get(category) ?? category,
    scope: parseScope(stored.scope),
    source,
    originSessionIds: stored.originSessionIds ?? [],
    confidence: deriveConfidence(source, lastVerifiedAt),
    lastVerifiedAt,
    projectId: stored.projectId ?? null,
    scopeReason: stored.scopeReason ?? null,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  }
}

/**
 * Derive an entry's confidence from facts the store already holds, so it is a
 * stable reading rather than a model output: a user-authored entry is the
 * authority, a captured entry the user has verified ranks next, and a captured
 * entry the user has never seen ranks last.
 * @param source - Who wrote the entry.
 * @param lastVerifiedAt - Instant the user last confirmed it, or null.
 * @returns Confidence in [0, 1]; never persisted, always recomputed.
 */
function deriveConfidence(source: KnowledgeBaseEntrySource, lastVerifiedAt: number | null): number {
  if (source === 'user') return 1
  return lastVerifiedAt === null ? 0.5 : 0.75
}

/**
 * @param stored - Record read from the domain.
 * @param names - Category id to display name for the current store.
 * @returns The stored category id when its record still exists, the default otherwise.
 */
function resolveStoredCategory(
  stored: Pick<StoredKnowledgeBaseEntry, 'category'>,
  names: ReadonlyMap<string, string>,
): string {
  const category = stored.category
  return category !== undefined && names.has(category)
    ? category
    : DEFAULT_KNOWLEDGE_BASE_CATEGORY
}

/**
 * Project a wire entry onto its stored record. `categoryName` is derived from
 * the categories table and never persisted with the entry.
 * @param entry - Entry built by the service.
 * @returns The record to store.
 */
function storeEntry(entry: KnowledgeBaseEntry): StoredKnowledgeBaseEntry {
  return {
    id: entry.id,
    title: entry.title,
    content: entry.content,
    tags: [...entry.tags],
    aliases: [...entry.aliases],
    category: entry.category,
    scope: encodeScope(entry.scope),
    source: entry.source,
    originSessionIds: entry.originSessionIds.length === 0 ? undefined : [...entry.originSessionIds],
    lastVerifiedAt: entry.lastVerifiedAt ?? undefined,
    projectId: entry.projectId ?? undefined,
    scopeReason: entry.scopeReason ?? undefined,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
}

/**
 * @param domain - Open knowledge base domain.
 * @returns Category id to display name for the current store.
 */
function categoryNames(domain: Domain<typeof knowledgeBaseDomain>): Map<string, string> {
  return new Map([...domain.table('categories').entries()].map(([id, record]) => [id, record.name]))
}

/**
 * @param entries - Entries being returned to the page.
 * @returns Entry count per category id, omitting categories with no entries.
 */
function countEntriesByCategory(entries: readonly KnowledgeBaseEntry[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
  return counts
}

/**
 * Group the entries a capture wrote by the sessions they came from, so an
 * upgrade can rebuild each conversation's capture record. Only entries that
 * carry the conversation tag have an origin; a user entry has none.
 * @param stored - Every stored entry.
 * @returns Capture slots keyed by the session id that produced them.
 */
function conversationOrigins(
  stored: readonly StoredKnowledgeBaseEntry[],
): Map<string, StoredCaptureSlot[]> {
  const origins = new Map<string, StoredCaptureSlot[]>()
  for (const entry of stored) {
    if (!entry.tags.includes(CONVERSATION_TAG)) continue
    for (const sessionId of entry.originSessionIds ?? []) {
      const slot: StoredCaptureSlot = { slot: entry.id, entryId: entry.id, originalTitle: entry.title }
      const slots = origins.get(sessionId)
      if (slots === undefined) origins.set(sessionId, [slot])
      else slots.push(slot)
    }
  }
  return origins
}

/**
 * List the store's categories, most-used first. Ties break by the seeded
 * order and then by name so the page's chips render in a stable order.
 * @param domain - Open knowledge base domain.
 * @param counts - Entry count per category id.
 * @returns Every category with its entry count.
 */
function readCategories(
  domain: Domain<typeof knowledgeBaseDomain>,
  counts: ReadonlyMap<string, number>,
): KnowledgeBaseCategoryRecord[] {
  const seeded = new Map<string, number>(
    SEEDED_KNOWLEDGE_BASE_CATEGORIES.map((id, index): [string, number] => [id, index]),
  )
  return [...domain.table('categories').entries()]
    .map(([id, record]) => ({ id, name: record.name, entryCount: counts.get(id) ?? 0 }))
    .toSorted((left, right) => {
      if (left.entryCount !== right.entryCount) return right.entryCount - left.entryCount
      const leftSeed = seeded.get(left.id) ?? Number.MAX_SAFE_INTEGER
      const rightSeed = seeded.get(right.id) ?? Number.MAX_SAFE_INTEGER
      if (leftSeed !== rightSeed) return leftSeed - rightSeed
      return left.name.localeCompare(right.name)
    })
}

/**
 * @param domain - Open knowledge base domain.
 * @returns Every category with its current entry count, most-used first, so a
 * classification prompt offers the names a model should reuse before proposing one.
 */
function categoryInventory(
  domain: Domain<typeof knowledgeBaseDomain>,
): CategoryInventoryItem[] {
  const names = categoryNames(domain)
  const counts = countEntriesByCategory(
    [...domain.table('entries').entries()].map(([, stored]) => toEntry(stored, names)),
  )
  return readCategories(domain, counts).map(record => ({ name: record.name, entryCount: record.entryCount }))
}

/**
 * @param domain - Open knowledge base domain.
 * @returns How many categories hold at least one entry, the number `maxCategories` bounds.
 */
function categoriesInUse(domain: Domain<typeof knowledgeBaseDomain>): number {
  const names = categoryNames(domain)
  const ids = new Set<string>()
  for (const [, stored] of domain.table('entries').entries()) {
    ids.add(resolveStoredCategory(stored, names))
  }
  return ids.size
}

/**
 * Move every entry filed under one category to another.
 * @param domain - Open knowledge base domain.
 * @param from - Category id whose entries move out.
 * @param to - Category id that keeps the moved entries.
 */
async function reassignEntries(
  domain: Domain<typeof knowledgeBaseDomain>,
  from: string,
  to: string,
): Promise<void> {
  const table = domain.table('entries')
  for (const [id, stored] of [...table.entries()]) {
    if (stored.category !== from) continue
    await table.put(id, { ...stored, category: to })
  }
}

/**
 * @param raw - Tags from storage or a request.
 * @returns Trimmed, case-insensitively de-duplicated tags capped at `MAX_TAGS`.
 */
function cleanTags(raw: readonly string[]): string[] {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const tag = value.trim()
    if (tag === '') continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= MAX_TAGS) break
  }
  return tags
}

/**
 * @param raw - Aliases from storage or a capture item.
 * @param cap - Most aliases to keep; a capture pass passes the configured limit.
 * @returns Trimmed, case-insensitively de-duplicated aliases capped at `cap`.
 */
function cleanAliases(raw: readonly string[] | undefined, cap: number = MAX_ALIASES): string[] {
  const aliases: string[] = []
  const seen = new Set<string>()
  for (const value of raw ?? []) {
    const alias = value.trim()
    if (alias === '') continue
    const key = alias.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    aliases.push(alias)
    if (aliases.length >= cap) break
  }
  return aliases
}

/**
 * @param left - Persisted tags.
 * @param right - Normalized tags.
 * @returns Whether both lists hold the same tags in the same order.
 */
function sameTags(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  return left.every((tag, index) => tag === right[index])
}

/**
 * Validate and normalize editable fields. The request carries a category
 * display name, not an id: the caller resolves it against the category table
 * after this check, so a brand-new name is valid here.
 * @param request - Untrusted Remote request body.
 * @returns Normalized fields with the requested category name, or a failure result.
 */
function normalize(
  request: KnowledgeBaseCreateRequest,
): {
  readonly title: string
  readonly content: string
  readonly tags: string[]
  readonly scope: KnowledgeBaseScope
  readonly categoryName: string | undefined
}
  | Extract<KnowledgeBaseMutationResult, { ok: false }> {
  const title = request.title.trim()
  if (title === '') {
    return { ok: false, code: 'invalid', message: 'title must not be empty' }
  }
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, code: 'invalid', message: `title exceeds ${MAX_TITLE_LENGTH} characters` }
  }
  if (request.content.length > MAX_CONTENT_LENGTH) {
    return { ok: false, code: 'invalid', message: `content exceeds ${MAX_CONTENT_LENGTH} characters` }
  }
  const rawCategory = request.category?.trim() ?? ''
  if (rawCategory.length > MAX_CATEGORY_NAME_LENGTH) {
    return {
      ok: false,
      code: 'invalid',
      message: `category name exceeds ${MAX_CATEGORY_NAME_LENGTH} characters`,
    }
  }
  const scope = resolveScope(request.scope)
  if (scope === undefined) {
    return { ok: false, code: 'invalid', message: 'scope must be "user" or name a workspace id' }
  }
  const tags: string[] = []
  const seen = new Set<string>()
  for (const raw of request.tags) {
    const tag = raw.trim()
    if (tag === '') continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    if (tag.length > MAX_TAG_LENGTH) {
      return { ok: false, code: 'invalid', message: `tag "${tag}" exceeds ${MAX_TAG_LENGTH} characters` }
    }
    seen.add(key)
    tags.push(tag)
    if (tags.length >= MAX_TAGS) break
  }
  return {
    title,
    content: request.content,
    tags,
    scope,
    categoryName: rawCategory === '' ? undefined : rawCategory,
  }
}

export default KnowledgeBaseService
