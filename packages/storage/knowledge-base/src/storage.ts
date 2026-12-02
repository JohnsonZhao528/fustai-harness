/**
 * Durable knowledge base records. Entries and categories are plain records;
 * retrieval happens in memory on the page, so the storage schema stays a
 * lossless projection.
 * @module @deepseek-ai/dsh-knowledge-base/src/storage
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const entrySchema = z.object({
  id: z.string(),
  title: z.string(),
  content: z.string(),
  tags: z.array(z.string()),
  /**
   * Alternative names, synonyms, and keywords for the same thing, written by a
   * capture model. Ranked with the same weight as tags, so "包管理器" reaches an
   * entry whose body only says `pnpm`. Records written before aliases shipped
   * omit the field.
   */
  aliases: z.array(z.string()).optional(),
  category: z.string().optional(),
  scope: z.string().optional(),
  /**
   * Who produced the entry: `user` for a page create or edit, `capture` for a
   * capture model. Records written before the field shipped omit it and are read
   * as `capture` when they carry the conversation tag, `user` otherwise. The
   * value feeds the derived confidence an entry reports.
   */
  source: z.string().optional(),
  /**
   * Epoch milliseconds of the last time the user confirmed the entry is still
   * correct. Absent means never confirmed, which lowers the confidence a model
   * written entry reports without making it invisible.
   */
  lastVerifiedAt: z.number().int().optional(),
  /**
   * Identity of the repository the entry was captured from, resolved from the
   * session working directory when it names one. Absent means the entry is not
   * tied to a repository, so two repositories sharing a workspace cannot be told
   * apart and the page says so instead of implying isolation.
   */
  projectId: z.string().optional(),
  /**
   * Why the entry holds its scope, as the capture model stated it. Stored so the
   * page can show a wrong filing rather than a silent one.
   */
  scopeReason: z.string().optional(),
  /**
   * Session ids the entry was captured from, in the order passes recorded them.
   * Weak references: an entry outlives the session it came from, so an id here
   * may name a session the store has already dropped. Absent for a user entry
   * and for a conversation import written before the field shipped.
   */
  originSessionIds: z.array(z.string()).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})

/** Entry as persisted; records written before a field shipped omit that field. */
export type StoredKnowledgeBaseEntry = z.infer<typeof entrySchema>

const categorySchema = z.object({
  id: z.string(),
  name: z.string(),
  normalized: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})

/**
 * Category as persisted. `normalized` is the identity key a write matches
 * before creating a record, so one display name cannot become two categories.
 */
export type StoredKnowledgeBaseCategory = z.infer<typeof categorySchema>

/**
 * One entry a capture pass created from a conversation, keyed by the stable
 * slot the pass assigned it. The slot, not the title, is the identity: a user
 * who renames the entry keeps the same slot, so the next pass finds it instead
 * of creating a second row.
 */
const captureSlotSchema = z.object({
  slot: z.string(),
  entryId: z.string(),
  /** Title the entry had when the pass first created it, for display only. */
  originalTitle: z.string(),
})

/** One captured entry's slot identity as persisted. */
export type StoredCaptureSlot = z.infer<typeof captureSlotSchema>

/**
 * One entry's dense vector for the model that produced it, keyed by entry id so
 * an entry holds at most one current row. `contentHash` is the SHA-256 of the
 * text the vector was computed from, and `model`, `revision`, `license` and
 * `dimensions` name the producer, which lets an index name the model that
 * produced the vector.
 * A row is reusable only while the entry's text hash and the provider's model
 * identity both match it, so only those changes cost an inference. Rows written
 * by an older model stay readable until a later pass replaces them, which is
 * why near-duplicate grouping compares only rows that share a model identity.
 */
const embeddingSchema = z.object({
  entryId: z.string(),
  model: z.string(),
  revision: z.string(),
  license: z.string(),
  dimensions: z.number().int(),
  vector: z.array(z.number()),
  contentHash: z.string(),
  embeddedAt: z.number().int(),
})

/** Entry vector and the model identity persisted with it. */
export type StoredKnowledgeBaseEmbedding = z.infer<typeof embeddingSchema>

/** Capture bookkeeping for one conversation, keyed by session id. */
const captureSchema = z.object({
  sessionId: z.string(),
  /** Display title of the source conversation at the last pass. */
  title: z.string(),
  /** Digest of the conversation content at the last pass; unchanged means no new work. */
  digest: z.string(),
  slots: z.array(captureSlotSchema),
  /** Model calls spent on this conversation so far. */
  attempts: z.number().int(),
  /** Failure text of the last attempt; empty when the last attempt succeeded. */
  lastError: z.string(),
  /**
   * The pass judged this conversation not worth remembering. The record keeps
   * the digest it judged, so an unchanged conversation is never rejudged while
   * an edited one is.
   */
  suppressed: z.boolean(),
  /** Epoch milliseconds of the last pass that completed. */
  capturedAt: z.number().int(),
})

/** Capture bookkeeping as persisted. */
export type StoredCapture = z.infer<typeof captureSchema>

/**
 * One model-call budget window, keyed by `hour-<epoch-hour>` or
 * `day-<epoch-day>`. The separator is `-` rather than `:` because a key becomes
 * a file name in the `per-record` layout, which only accepts `[a-zA-Z0-9_-]`.
 */
const captureUsageSchema = z.object({
  /** Window key the counter belongs to. */
  key: z.string(),
  /** Model calls spent in this window. */
  count: z.number().int(),
  /** Epoch milliseconds of the last increment. */
  updatedAt: z.number().int(),
})

/**
 * Call-budget window as persisted. Counters live in storage, not process
 * memory: a desktop app restarts often and may run more than one window, and
 * an in-memory counter would reset or fork under both.
 */
export type StoredCaptureUsage = z.infer<typeof captureUsageSchema>

/**
 * Domain holding every note, the open-ended category records entries refer to,
 * and the vectors that rank them. Version 2 adds `categories`, the `captures`
 * bookkeeping that replaces title-matched conversation import, and the
 * `capture_usage` call-budget counters; `per-record` keeps each entry in its
 * own document (entries run to 200k characters) and lets version-1 units, which
 * stored the whole unit as one document, bootstrap once into this version.
 * `embeddings` joins version 2 without a bump: it adds a table without changing
 * what any stored record means, and an entry with no vector row is a valid
 * state the service handles by ranking on keywords alone. The source and
 * model-identity fields
 * `source`, `lastVerifiedAt`, `projectId`, `scopeReason`, and `originSessionIds`
 * join version 2 the same way: each is optional, a record without them is a
 * valid state, and an older reader that ignores them still reads every other
 * field correctly. The
 * SQLite backend
 * rejects a unit whose stamp differs from this descriptor, so raising the
 * version would strand every released unit with no migration path.
 */
export const knowledgeBaseDomain = defineDomain({
  name: 'knowledge_base',
  version: 2,
  layout: 'per-record',
  compatibleVersions: [1],
  tables: {
    entries: domainTable<string, StoredKnowledgeBaseEntry>(entrySchema),
    categories: domainTable<string, StoredKnowledgeBaseCategory>(categorySchema),
    captures: domainTable<string, StoredCapture>(captureSchema),
    capture_usage: domainTable<string, StoredCaptureUsage>(captureUsageSchema),
    embeddings: domainTable<string, StoredKnowledgeBaseEmbedding>(embeddingSchema),
  },
})
