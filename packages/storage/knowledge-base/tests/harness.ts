/**
 * In-memory knowledge base service fixture: real domain storage on a memory
 * backend, scripted session-query and workspace stubs, a scripted organize
 * model that records its calls, and an optional scripted embedding provider.
 * Session events and agent steps are replayable.
 */

import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, MessageSource } from '@deepseek-ai/dsh-llm'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { onTestFinished, vi } from 'vitest'
import type {
  EmbeddingAvailability,
  EmbeddingModel,
  EmbeddingRequest,
  EmbeddingService,
  EmbeddingVector,
} from '@deepseek-ai/dsh-embedding'
import type { KvUnitDescriptor } from '@deepseek-ai/dsh-storage'
import Storage from '@deepseek-ai/dsh-storage'
import { descriptorOf, DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../storage-domain/tests/helpers/memory-backend.ts'
import KnowledgeBaseService, { type Config } from '../src/index.ts'
import { normalizeCategoryName, SEEDED_KNOWLEDGE_BASE_CATEGORIES } from '../src/categories.ts'
import {
  knowledgeBaseDomain,
  type StoredCapture,
  type StoredCaptureUsage,
  type StoredKnowledgeBaseEmbedding,
  type StoredKnowledgeBaseEntry,
} from '../src/storage.ts'

export interface KnowledgeBaseHarness {
  ctx: Context
  service: Context['knowledgeBase']
  /** Organize model calls in dispatch order. */
  modelCalls: FakeModelCall[]
  /** Session ids whose transcript the service read, in dispatch order. */
  readSessionCalls: string[]
  /** `ctx.logger.warn` messages from plugin construction on, in dispatch order. */
  warnings: string[]
  /** Add or replace one conversation the session-query stub exposes. Function-typed for safe destructuring. */
  setSession: (session: FakeSession) => void
  /** Replay one session event as a live session would emit it. Function-typed for safe destructuring. */
  emitSessionEvent: (sessionId: string, type: string) => void
  /** Run the pre-step waterfall for one agent step and report what it admitted. Function-typed for safe destructuring. */
  preStep: (input: FakePreStep) => Promise<FakePreStepOutcome>
  /** Fake embedding provider the test mounted; `undefined` when it mounted none. */
  readonly embedding: FakeEmbedding | undefined
  /**
   * Read one table's persisted rows through a second backend over the same media,
   * as a process restart would see them.
   * @param table - Table name from the knowledge base domain descriptor.
   * @returns Rows keyed by record key.
   */
  readTable: <T>(table: string) => Promise<Record<string, T>>
}

/** One row seeded into the embedding table before the service starts. */
export type KnowledgeBaseEmbeddingSeed = readonly [key: string, row: StoredKnowledgeBaseEmbedding]

/** One call-budget row seeded into the capture-usage table before the service starts. */
export type KnowledgeBaseUsageSeed = readonly [key: string, row: StoredCaptureUsage]

/** One conversation record seeded into the captures table before the service starts. */
export type KnowledgeBaseCaptureSeed = readonly [key: string, row: StoredCapture]

/**
 * One stored entry with quiet defaults, so a test names only the fields it varies.
 * @param partial - Fields to override; `id` is always required.
 * @returns A row ready to seed into the entries table.
 */
export function entrySeed(
  partial: Partial<StoredKnowledgeBaseEntry> & Pick<StoredKnowledgeBaseEntry, 'id'>,
): StoredKnowledgeBaseEntry {
  return {
    title: 'Seeded entry',
    content: 'Seeded content.',
    tags: [],
    aliases: [],
    category: 'other',
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  }
}

/** Readiness the fake provider reports until a test changes it. */
const FAKE_EMBEDDING_MODEL: EmbeddingModel = {
  name: 'fake-bge',
  revision: 'rev-1',
  dimensions: 3,
  license: 'MIT',
  quantized: false,
}

/** Longest text the fake provider accepts, so fixtures build inputs the same way the service does. */
export const FAKE_EMBEDDING_MAX_INPUT_CHARS = 2000

/** Scripted outcome of one embedding call: the batch's vectors, or a failure. */
export type FakeEmbeddingOutcome =
  | { readonly vectors: readonly EmbeddingVector[] }
  | { readonly error: string }

/** Scripting for the fake embedding provider. */
export interface FakeEmbeddingOptions {
  /** Model identity the provider reports; defaults to a three-dimension fake. */
  readonly model?: EmbeddingModel
  /** Readiness returned by `status`; defaults to ready with the fixture model. */
  readonly status?: EmbeddingAvailability
  /**
   * Vector per exact embedding input. A text with no entry embeds as a zero
   * vector, which has no direction and so scores cosine `0`.
   */
  readonly vectors?: Readonly<Record<string, EmbeddingVector>>
  /** Outcomes for calls in dispatch order; later calls use `vectors`. */
  readonly outcomes?: readonly FakeEmbeddingOutcome[]
}

/** A mounted fake provider together with what it recorded. */
export interface FakeEmbedding {
  /** Service to hand to `ctx.provide('embedding', …)`. */
  readonly provider: EmbeddingService
  /** Requests the service made, in dispatch order. */
  readonly calls: readonly EmbeddingRequest[]
  /** Replace the readiness returned by later `status()` calls. Function-typed for safe destructuring. */
  setStatus: (status: EmbeddingAvailability) => void
}

/**
 * Build an embedding provider whose vectors come from a fixture table, so a test
 * controls cosine exactly instead of depending on weights.
 * @param options - Model identity, readiness, per-text vectors, and scripted outcomes.
 * @returns The provider plus its recorded requests.
 */
function fakeEmbedding(options: FakeEmbeddingOptions): FakeEmbedding {
  const model = options.model ?? FAKE_EMBEDDING_MODEL
  let status: EmbeddingAvailability = options.status ?? { state: 'ready', model }
  const calls: EmbeddingRequest[] = []
  const zero: EmbeddingVector = Array.from({ length: model.dimensions }, () => 0)
  const provider: EmbeddingService = {
    model,
    maxInputChars: FAKE_EMBEDDING_MAX_INPUT_CHARS,
    status: () => status,
    embed: async (request: EmbeddingRequest) => {
      calls.push(request)
      const outcome = options.outcomes?.[calls.length - 1]
      if (outcome !== undefined && 'error' in outcome) throw new Error(outcome.error)
      const vectors = outcome !== undefined
        ? outcome.vectors
        : request.texts.map(text => options.vectors?.[text] ?? zero)
      return { model: model.name, dimensions: model.dimensions, vectors }
    },
  }
  return { provider, calls, setStatus: (next: EmbeddingAvailability) => { status = next } }
}

/** One turn the fake agent loop proposes to run. */
export interface FakePreStep {
  /** Working directory of the agent's session; absent means no project scope. */
  readonly cwd?: string
  /** Messages the step proposes to admit; the last real user message drives recall. */
  readonly messages?: readonly FakeTurnMessage[]
  /** Step index within the turn; recall runs only at step 1. @default 1 */
  readonly step?: number
  /** Turn index. @default 1 */
  readonly turn?: number
  /** How the loop's own listeners answer before the knowledge base edits it. @default 'enter' */
  readonly terminal?: 'enter' | 'reject'
}

/** One message the fake agent loop proposes to admit. */
export interface FakeTurnMessage {
  readonly text: string
  /** Message source kind; defaults to a real user turn. */
  readonly sourceKind?: string
  /** Message content blocks; absent means one text block holding `text`. */
  readonly blocks?: readonly ContentBlock[]
}

/** What the pre-step waterfall admitted, reduced to what a test asserts. */
export interface FakePreStepOutcome {
  readonly kind: string
  /** Text of each admitted message, in order. */
  readonly texts: readonly string[]
}

/** One row seeded into storage before the service starts. */
export type KnowledgeBaseSeed = readonly [key: string, row: StoredKnowledgeBaseEntry]

/**
 * One scripted organize model reply: reply text ending in `stop`, a stream
 * error, or a non-stop finish with optional reasoning and text deltas.
 */
export type FakeModelReply =
  | string
  | { readonly error: string }
  | {
    readonly finish: 'tool-calls' | 'max-tokens' | 'aborted'
    /** Optional reasoning delta streamed before the reply text. */
    readonly reasoning?: string
    /** Reply text; absent streams no text blocks. */
    readonly text?: string
  }

/** One recorded organize model call. */
export interface FakeModelCall {
  readonly provider: string | undefined
  readonly model: string | undefined
  readonly maxTokens: number | undefined
  /** Reasoning effort the control selector requested, when it requested one. */
  readonly reasoningEffort: string | undefined
  readonly system: string | undefined
  readonly input: string
  /** Source kind the call stamps its user message with. */
  readonly sourceKind: string | undefined
}

/** One replayed turn in a fake session log; `other` is any non-message event. */
export type FakeSessionEvent =
  | { readonly type: 'user'; readonly text: string; readonly sourceKind?: string }
  | { readonly type: 'assistant'; readonly text: string; readonly reasoning?: string }
  | { readonly type: 'other' }

/** One fake session record with its replayed log. */
export interface FakeSession {
  readonly id: string
  /** Header origin; defaults to a root session. */
  readonly origin?: string
  /** Header seeded flag; defaults to a live conversation. */
  readonly seeded?: boolean
  /** Header working directory; absent on records that predate it. */
  readonly cwd?: string
  /** Stored title snapshot; absent means the snapshot succeeded without a title. */
  readonly title?: string
  /** This session's title-snapshot result rejects. */
  readonly titleResultFails?: true
  /** The whole title-snapshot read rejects when this session is requested. */
  readonly titleReadFails?: true
  /** Reading this session's log rejects. */
  readonly readFails?: true
  readonly events: readonly FakeSessionEvent[]
}

export interface KnowledgeBaseHarnessOptions {
  /** Partial plugin config over the schema defaults. */
  readonly config?: Partial<Config>
  /** Rows seeded into storage before the service starts. */
  readonly seed?: readonly KnowledgeBaseSeed[]
  /** Rows seeded into the embedding table before the service starts. */
  readonly seedEmbeddings?: readonly KnowledgeBaseEmbeddingSeed[]
  /** Rows seeded into the call-budget table before the service starts. */
  readonly seedUsage?: readonly KnowledgeBaseUsageSeed[]
  /** Rows seeded into the captures table before the service starts. */
  readonly seedCaptures?: readonly KnowledgeBaseCaptureSeed[]
  /**
   * Scripted embedding provider mounted as `ctx.embedding`; absent means the
   * profile has no local embedding capability at all.
   */
  readonly embedding?: FakeEmbeddingOptions
  /**
   * When true (the default), the six fixed category rows are written before
   * the service starts, so its own startup seed writes nothing. Set false to
   * observe that seed.
   */
  readonly seedCategories?: boolean
  /** Sessions returned by the sessionQuery stub; default none. */
  readonly sessions?: readonly FakeSession[]
  /** When true, no sessionQuery service is provided, as in profiles without it. */
  readonly noSessionQuery?: true
  /** When true, the session list lookup rejects, as a damaged session directory does. */
  readonly sessionListFails?: true
  /** Workspace roots the workspaceRegistry stub resolves, keyed by path. */
  readonly workspaces?: Readonly<Record<string, string>>
  /** When true, every workspaceRegistry path lookup rejects. */
  readonly workspaceResolveFails?: true
  /** Scripted organize model replies in dispatch order; a missing reply fails the stream. */
  readonly replies?: readonly FakeModelReply[]
  /**
   * Reasoning efforts the fake route advertises, least to greatest; defaults to
   * `['off', 'high']`. Pass a list without `off` for a route that cannot stop
   * reasoning at its minimum level.
   */
  readonly reasoningEfforts?: readonly string[]
  /** Write primitives that reject right after seeding, before the service starts. */
  readonly failWritesAfterSeed?: number
}

/** Scripted organize model that records each call and replays one reply. */
function fakeLlm(
  replies: readonly FakeModelReply[],
  calls: FakeModelCall[],
  reasoningEfforts: readonly string[],
): unknown {
  return {
    async prepareCall(
      request: { provider?: string; model?: string; maxTokens?: number },
      _signal?: AbortSignal,
      configure?: (controls: object, model: object) => Readonly<Record<string, unknown>>,
    ) {
      // The real runtime runs the caller's pure control selector before
      // resolving defaults; exercise it so the shipped prepareCall path runs.
      const tuned: Readonly<Record<string, unknown>> = configure === undefined
        ? {}
        : {
          ...configure(
            { maxTokens: request.maxTokens },
            { reasoning: { efforts: reasoningEfforts.map(id => ({ id })) } },
          ),
          provider: request.provider,
          model: request.model,
        }
      const reply = replies[calls.length] ?? { error: 'no scripted reply' }
      return {
        config: { ...request, ...tuned },
        stream: (options: {
          messages: readonly {
            content: readonly { type: string; text?: string }[]
            source?: { kind?: string }
          }[]
          system?: string
        }) => {
          const block = options.messages[0]?.content[0]
          calls.push({
            provider: request.provider,
            model: request.model,
            maxTokens: request.maxTokens,
            reasoningEffort: typeof tuned.reasoningEffort === 'string' ? tuned.reasoningEffort : undefined,
            system: options.system,
            input: block?.type === 'text' && block.text !== undefined ? block.text : '',
            sourceKind: options.messages[0]?.source?.kind,
          })
          return replyStream(reply)
        },
      }
    },
  }
}

/** One scripted reply as a chunk stream. */
async function* replyStream(reply: FakeModelReply): AsyncGenerator<{
  type: string
  index?: number
  text?: string
  reason?: { kind: string; failure?: { message: string; code: string } }
}> {
  if (typeof reply === 'string') {
    yield { type: 'text-delta', index: 0, text: reply }
    yield { type: 'finish', reason: { kind: 'stop' } }
    return
  }
  if ('error' in reply) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: reply.error, code: 'FAKE_MODEL' } } }
    return
  }
  if (reply.reasoning !== undefined) yield { type: 'reasoning-delta', index: 0, text: reply.reasoning }
  if (reply.text !== undefined) {
    yield { type: 'text-delta', index: reply.reasoning === undefined ? 0 : 1, text: reply.text }
  }
  yield {
    type: 'finish',
    reason: reply.finish === 'aborted'
      ? { kind: 'aborted', failure: { message: 'call aborted', code: 'ABORTED' } }
      : { kind: reply.finish },
  }
}

/** Registry stub resolving only the paths the test registered, or rejecting every lookup. */
function fakeWorkspaceRegistry(
  workspaces: Readonly<Record<string, string>>,
  resolveFails?: true,
): unknown {
  return {
    resolveByPath: async (path: string) => {
      if (resolveFails) throw new Error(`workspace lookup failed for ${JSON.stringify(path)}`)
      const id = workspaces[path]
      return id === undefined ? undefined : { id: WorkspaceId(id), path }
    },
  }
}

/** Session-query stub replaying the scripted sessions, including later additions. */
function fakeSessionQuery(sessions: FakeSession[], readCalls: string[], listFails?: true): unknown {
  const find = (id: string) => sessions.find(session => session.id === id)
  return {
    listSessions: async () => {
      if (listFails) throw new Error('session list failed')
      return sessions.map(session => ({
        header: {
          id: session.id,
          origin: session.origin ?? 'user',
          isSeeded: session.seeded ?? false,
          ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
        },
      }))
    },
    readTitleSnapshots: async (ids: readonly string[]) => {
      if (ids.some(id => find(id)?.titleReadFails)) throw new Error('title snapshot read failed')
      return ids.map((id) => {
        const session = find(id)
        if (session === undefined || session.titleResultFails) {
          return { sessionId: id, status: 'rejected', reason: new Error('snapshot failed') }
        }
        return {
          sessionId: id,
          status: 'fulfilled',
          value: {
            session: {},
            ...(session.title === undefined ? {} : { title: { title: session.title } }),
          },
        }
      })
    },
    readSession: async (id: string) => {
      readCalls.push(id)
      const session = find(id)
      if (session === undefined || session.readFails) throw new Error(`cannot read session ${id}`)
      return { session: {}, events: session.events.map(toLogEvent) }
    },
  }
}

/** Project one scripted turn onto its session-log event shape. */
function toLogEvent(event: FakeSessionEvent): unknown {
  if (event.type === 'user') {
    return {
      type: 'user/message',
      data: {
        source: { kind: event.sourceKind ?? 'user' },
        content: [{ type: 'text', text: event.text }],
      },
    }
  }
  if (event.type === 'other') return { type: 'tool/use', data: {} }
  const content: { type: string; text: string }[] = []
  if (event.reasoning !== undefined) content.push({ type: 'reasoning', text: event.reasoning })
  content.push({ type: 'text', text: event.text })
  return { type: 'assistant/message', data: { message: { role: 'assistant', content } } }
}

/** Build the service over a memory backend with the scripted stubs. */
export async function harness(options: KnowledgeBaseHarnessOptions = {}): Promise<KnowledgeBaseHarness> {
  const {
    config,
    seed = [],
    seedEmbeddings = [],
    seedUsage = [],
    seedCaptures = [],
    seedCategories = true,
    sessions = [],
    workspaces = {},
    replies = [],
    reasoningEfforts = ['off', 'high'],
    noSessionQuery,
    sessionListFails,
    failWritesAfterSeed,
    workspaceResolveFails,
    embedding,
  } = options
  const ctx = new Context()
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  const backend = new MemoryStorageBackend(pool)
  ctx.effect(() => ctx.storage.backend.register('fixture', backend))
  ctx.effect(() => async () => { await backend.close() })
  const descriptor: KvUnitDescriptor = descriptorOf(knowledgeBaseDomain)
  if (seed.length > 0 || seedEmbeddings.length > 0 || seedUsage.length > 0 || seedCaptures.length > 0 || seedCategories) {
    const unit = await backend.kv.open(descriptor)
    try {
      if (seedCategories) {
        for (const id of SEEDED_KNOWLEDGE_BASE_CATEGORIES) {
          await unit.putRecord('categories', id, {
            id,
            name: id,
            normalized: normalizeCategoryName(id),
            createdAt: 0,
            updatedAt: 0,
          })
        }
      }
      for (const [key, row] of seed) await unit.putRecord('entries', key, row)
      for (const [key, row] of seedEmbeddings) await unit.putRecord('embeddings', key, row)
      for (const [key, row] of seedUsage) await unit.putRecord('capture_usage', key, row)
      for (const [key, row] of seedCaptures) await unit.putRecord('captures', key, row)
    } finally {
      await unit.close()
    }
  }
  if (failWritesAfterSeed !== undefined) pool.failNextWrites = failWritesAfterSeed
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  ctx.effect(() => {
    const unmount = ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    return async () => { await facility.closeAll(); unmount() }
  })
  const modelCalls: FakeModelCall[] = []
  const readSessionCalls: string[] = []
  const records: FakeSession[] = [...sessions]
  const warnings: string[] = []
  ctx.provide('llm', fakeLlm(replies, modelCalls, reasoningEfforts) as never)
  ctx.provide('workspaceRegistry', fakeWorkspaceRegistry(workspaces, workspaceResolveFails) as never)
  if (!noSessionQuery) {
    ctx.provide('sessionQuery', fakeSessionQuery(records, readSessionCalls, sessionListFails) as never)
  }
  const embeddings = embedding === undefined ? undefined : fakeEmbedding(embedding)
  if (embeddings !== undefined) ctx.provide('embedding', embeddings.provider)
  // The constructor warns before a test can attach, so capture warnings from here on.
  vi.spyOn(ctx.logger, 'warn').mockImplementation((format: unknown) => { warnings.push(String(format)) })
  const fiber = await ctx.plugin(KnowledgeBaseService, config ?? {})
  onTestFinished(() => fiber.dispose())
  return {
    ctx,
    service: ctx.knowledgeBase,
    modelCalls,
    readSessionCalls,
    warnings,
    embedding: embeddings,
    readTable: async <T>(table: string): Promise<Record<string, T>> => {
      const reader = new MemoryStorageBackend(pool)
      const unit = await reader.kv.open(descriptor)
      try {
        const { tables } = await unit.loadAll()
        return tables[table] as Record<string, T>
      } finally {
        await unit.close()
      }
    },
    setSession: (session: FakeSession) => {
      const index = records.findIndex(record => record.id === session.id)
      if (index === -1) records.push(session)
      else records[index] = session
    },
    emitSessionEvent: (sessionId: string, type: string) => {
      // The capture listener reads only the session id and the event type.
      ctx.emit('session/event', { id: sessionId } as never, { type } as never)
    },
    preStep: async (input: FakePreStep) => {
      const messages = (input.messages ?? []).map(message => createUserMessage({
        content: message.blocks ?? [{ type: 'text' as const, text: message.text }],
        // The fixture scripts a producer tag the real map does not declare, so it
        // asserts the source the way a merge-extensible producer would add one.
        source: { kind: message.sourceKind ?? 'user' } as MessageSource,
      }))
      const terminal = input.terminal === 'reject'
        ? { kind: 'reject' }
        : { kind: 'enter', startsRequestSeries: true, messages }
      const decision = await ctx.waterfall(
        'agent/pre-step',
        {
          agent: { session: { header: { cwd: input.cwd } } },
          messages,
          turn: input.turn ?? 1,
          step: input.step ?? 1,
          signal: new AbortController().signal,
        } as never,
        async () => terminal as never,
      )
      return decision.kind === 'reject'
        ? { kind: decision.kind, texts: [] }
        : {
          kind: decision.kind,
          texts: decision.messages.map(message =>
            message.content.map(block => block.type === 'text' ? block.text : '').join('')),
        }
    },
  }
}

/** Let the service's queued async work run to completion under real or fake timers. */
export async function settle(): Promise<void> {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  else await new Promise(resolve => setTimeout(resolve, 0))
}
