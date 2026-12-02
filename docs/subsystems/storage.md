# Storage

English | [中文](storage.zh.md)

The storage subsystem persists everything that is not a session event log (session logs have their own seam — [persistence.md](persistence.md)). It is one optional capability, not part of the agent-loop spine, split as a [capability seam](../../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md): the hub and Service Definition ([dsh-storage](../../packages/storage/storage), `ctx.storage`), the Service Providers ([dsh-storage-json](../../packages/storage/storage-json), registered as `json`, and [dsh-storage-sqlite](../../packages/storage/storage-sqlite), registered as `sqlite`), and the Consumer data form ([dsh-storage-domain](../../packages/storage/storage-domain), `ctx.storageDomain`, also reachable as `ctx.storage.domain`) — the backend contract's only Consumer and the typed API everything else uses. The hub performs no IO itself: backends own media, data forms own semantics, and product packages never touch backends directly. Design record: [domain KV storage Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md).

Source: [`packages/storage/storage/src/backend.ts`](../../packages/storage/storage/src/backend.ts) · [`packages/storage/storage-domain/src/spec.ts`](../../packages/storage/storage-domain/src/spec.ts) · [`packages/storage/storage-domain/src/events.ts`](../../packages/storage/storage-domain/src/events.ts)

## The hub: `ctx.storage`

`Storage` ([signatures](#ctxstorage--storage)) is a meeting point, not a store. `ctx.storage.backend` is a name → backend table: multiple backends stay mounted side by side, and which backend serves which consumer is that consumer's configuration (the domain layer's route table), never a hub-global choice. `register(name, backend)` returns the disposer; duplicate names and unknown lookups throw `StorageError`. Disposal only unregisters the name — the owning plugin closes the backend after unregistering. Each backend plugin also publishes a lifecycle-only service key (`storageBackendServiceKey(name)`), which form providers inject so their activation cannot race backend registration.

Data forms mount on the hub under a merge-extensible key map:

```ts type-equiv
/**
 * Data forms mountable on the hub, keyed by form name. Form owners extend
 * this map via declaration merging (the domain layer merges
 * `domain: DomainFacility`) and mount the facility in their `apply`.
 */
interface StorageForms {}
```

`mount(form, facility)` is an effect whose disposer unmounts; a second mount of the same key throws `duplicate-mount`. `form(form)` resolves a mounted facility and throws `form-not-mounted` until the owning plugin loads — assemblies order plugins accordingly rather than silently deferring. The domain layer merges `domain: DomainFacility`, so `ctx.storage.domain` and `ctx.storageDomain` are the same object.

## The backend contract

```ts type-equiv
/**
 * One registered backend. A backend owns exactly one medium and shares its
 * lifecycle across all facets; facets are optional members — a backend that
 * cannot serve a data kind simply omits it, and resolution fails loud instead.
 */
interface StorageBackend {
  /** Key-value operations; absent when this backend cannot serve them. */
  readonly kv?: KvFacet

  /**
   * Drain in-flight writes across all open units and release the medium.
   * Idempotent; concurrent and repeated calls resolve once teardown finishes.
   * @returns resolution after the medium is released.
   */
  close(): Promise<void>
}
```

A backend owns one medium (a file-tree root, a database file) and exposes optional operation groups; `kv` is the only shipped group. `KvFacet.open(descriptor)` opens one named unit — `KvUnitDescriptor` carries the name, current format version, optional compatible record versions, table names, and whether a global singleton slot exists — and returns a `KvUnit` with `loadAll`, `putRecord`, `deleteRecord`, `setGlobal`, and `close`. Unit and table names must match `UNIT_NAME_RE` (safe as a file name and as a SQL identifier segment); record keys are arbitrary strings that never reach file paths. A unit does not serialize concurrent writes — ordering belongs to the caller — but each single call is atomic on the medium and durable once resolved. A `single` medium stamped with a different version rejects `version-mismatch`; a `per-record` document stamped outside the accepted set reads as absent. A medium that cannot be parsed as the unit rejects `malformed-medium`. [`backend.ts`](../../packages/storage/storage/src/backend.ts) is the normative clause-by-clause contract, and the shared conformance suite in [`tests/contract.ts`](../../packages/storage/storage/tests/contract.ts) checks every clause against each backend. The [json backend](../../packages/storage/storage-json/README.md) republishes one whole human-readable file per unit atomically; the [sqlite backend](../../packages/storage/storage-sqlite/README.md) stores one document per row in one database for frequently updated data.

## Declaring a domain

A domain is declared once by its owning package as a spec object — the single source of the domain's identity, layout, and record schemas (zod, so `z.infer` keeps consumer types un-duplicated):

```ts type-equiv
/** Static declaration of one domain: identity, version, and record layout. */
interface DomainSpec {
  /** Domain name; must match `UNIT_NAME_RE` (doubles as the backend unit name). */
  readonly name: string
  /** Current domain format version; reads enforce it according to the selected layout. */
  readonly version: number
  /**
   * Medium layout for the backend unit: `single` (the default) stores the
   * whole unit as one document; `per-record` stores each record as its own
   * document, for units whose records are large, sparse, or individually
   * disposable — the projection cache — and scopes version checks per record
   * (an unaccepted record document is discarded, never migrated).
   */
  readonly layout?: 'single' | 'per-record'
  /**
   * Older domain versions whose stored records the current record schemas
   * also accept (the declaring owner vouches for that, typically by
   * declaring the fields older records lack as optional). `per-record` backends
   * read documents stamped with a listed version instead of discarding them,
   * and accept a legacy whole-unit file so stamped for the one-time
   * bootstrap; writes always stamp {@link version}.
   */
  readonly compatibleVersions?: readonly number[]
  /**
   * What `open` does with a stored table record that fails its zod schema.
   * Absent (the default), the whole open rejects with `invalid-record` —
   * right for authoritative data. `'backup-and-skip'` is for domains whose
   * records are disposable derived data: the backend moves the record's
   * document aside (`KvUnit.backupRecord`), the failure is logged with
   * its cause, and the open continues with the record absent. A backend
   * without `backupRecord` (no per-record document to move) falls back
   * to the rejecting default. The global slot always rejects.
   */
  readonly invalidRecords?: 'backup-and-skip'
  /** Optional global singleton slot. */
  readonly global?: DomainGlobalSpec<unknown>
  /** Table declarations keyed by table name; each name must match `UNIT_NAME_RE`. */
  readonly tables: Record<string, DomainTableSpec>
}
```

`defineDomain(spec)` pins the spec's literal types and fails loud at the owner's module load, before any medium is touched: a domain or table name outside `UNIT_NAME_RE`, a version that is not a non-negative integer, or a global schema that accepts `null` all throw (`null` is the medium's "never written" sentinel, so a stored nullable global could not round-trip). `domainTable<K, V>(schema)` declares one table with a phantom compile-time key type (typically a [branded id](core.md#branded-ids)); `descriptorOf(spec)` projects the backend-facing unit descriptor.

## The open domain

```ts type-equiv
/** One open domain, typed by its spec. */
interface Domain<S extends DomainSpec> {
  /** Domain name from the spec. */
  readonly name: string
  /** Global singleton handle; a spec without `global` has no usable handle (`never`). */
  readonly global: DomainGlobalHandleOf<S>
  /**
   * Resolve one declared table handle. Handles are stable — repeated calls
   * return the same instance.
   * @param name - Declared table name.
   * @returns the typed table handle.
   */
  table<N extends keyof S['tables'] & string>(name: N): KvTable<TableKeyOf<S, N>, TableValueOf<S, N>>

  /**
   * Close this domain: reject new writes immediately, drain already-queued
   * writes (their events still emit), release the backend unit, then free
   * the domain name for a later open. Idempotent — repeated calls share one
   * teardown. The consumer owns this call (typically as its own `ctx.effect`
   * disposer); the facility closes any domain left open when it unmounts.
   * @returns resolution after the unit is released.
   */
  close(): Promise<void>
}
```

Reads are synchronous from authoritative in-memory state: `KvTable` exposes `get`/`entries`/`keys`/`size` (snapshot iterators that stay stable while queued writes land), and the global handle's `get()` serves the spec's `initial` until the first `set` materializes the slot on the medium. Every write — `put`, `delete`, `update`, `global.set` — queues on one per-domain chain and reaches backend durability first, then mutates memory, then emits `domain/changed`; a rejected backend write leaves memory untouched, so reads never diverge from the medium. `update(key, fn)` is an atomic read-modify-write at its chain slot (a missing key rejects `missing-key`); `delete` of an absent key resolves `false` with no write and no event. Returned records are the stored objects themselves, not copies — replace via `put`/`update`, never mutate in place.

## The domain facility: `ctx.storageDomain`

`DomainFacility` ([signatures](#ctxstoragedomain--domainfacility)) opens declared domains over routed backends. Routing is the domain plugin's configuration, never the hub's: `backend` names the required default route and `routes` overrides it per domain name. `open(spec)` runs a strict sequence, each step failing the whole call: it rejects a name already open or still closing (`already-open`), resolves the route (`backend-not-found`), requires the backend's `kv` facet (`facet-unsupported`), opens the unit (backend `version-mismatch`/`malformed-medium` pass through), and validates every stored record and global against the spec's zod schemas (`invalid-record` with the offending table and key). The caller owns the returned handle and releases it with `Domain.close()`; domains still open when the plugin unmounts are closed by the facility, and a closed domain's name frees for reopening only after teardown fully completes. `get(name)` is an untyped diagnostic lookup onto the package-private `DomainImpl` runtime behind every typed handle; `closeAll()` is the unmount path.

## The change event: `domain/changed`

Every durable write emits one event strictly after the backend acknowledged durability, in the domain's write-chain order ([event entry](#domainchanged--emit)):

```ts type-equiv
/** Shared location fields of one durable domain change. */
interface DomainChangedBase {
  /** Owning domain name. */
  readonly domain: string
  /** Table name; `''` for a global-singleton write. */
  readonly table: string
  /** Record key; `''` for a global-singleton write. */
  readonly key: string
}
```

```ts type-equiv
/** One durable domain change; a closed union — switch on `operation`. */
type DomainChanged = DomainChangedPut | DomainChangedDeleted
```

`put` (inserts, overwrites, and global writes) carries the new snapshot in `value` — never the old value; a diffing consumer keeps its own previous snapshot. `deleted` is a tombstone with no value. The event is a notification, not a transaction participant: the commit point has passed at emission, so a synchronously throwing listener is contained with a logged warning rather than rejecting the already-durable write, and emitted values equal the in-memory state at emission. The event is in-process only; cross-process change push is a recorded limitation ([package README](../../packages/storage/storage-domain/README.md)).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxembedding--embeddingservice"></a>

### `ctx.embedding` — `EmbeddingService`

A supplied text embedding provider.

```ts cordis-catalog
/**
 * Read current readiness without downloading, loading, or running inference.
 * @returns the provider's present availability state.
 */
status(): EmbeddingAvailability

/**
 * Embed a batch of texts. Vectors follow the request order and length.
 * @param request - texts to embed and optional cancellation signal.
 * @returns model name, shared dimensionality, and one vector per text.
 */
embed(request: EmbeddingRequest): Promise<EmbeddingResult>
```

Source: [`packages/storage/embedding/src/index.ts`](../../packages/storage/embedding/src/index.ts)

<a id="ctxknowledgebase--knowledgebaseservice"></a>

### `ctx.knowledgeBase` — `KnowledgeBaseService`

Create, update, list, and remove durable knowledge base entries.

Writes are validated and normalized here so every reader sees the same tag spelling and the page can trust the payload it receives. With the optional organize model configured, the service also captures durable facts from conversations as they finish, reclassifies legacy entries, and — when `autoRecall` is on — injects the best matches before a turn.

```ts cordis-catalog
/**
 * List every entry, most recently updated first.
 * @returns Entries, the categories they resolve through, and the read time.
 */
@Remote('list') async list(): Promise<KnowledgeBaseSnapshot>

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
async search(query: string, options: KnowledgeBaseSearchOptions): Promise<KnowledgeBaseSearchResult>

/**
 * List the store's categories with the number of entries filed under each,
 * most-used first. The model-facing search tool reads this to offer the
 * caller a category filter it could not otherwise know.
 * @returns Every category with its entry count.
 */
async categories(): Promise<KnowledgeBaseCategoryRecord[]>

/**
 * Create one entry.
 * @param request - Title, body, tags, and optional category name.
 * @returns The stored entry or a structured failure.
 */
@Remote('create') async create(request: KnowledgeBaseCreateRequest): Promise<KnowledgeBaseMutationResult>

/**
 * Replace one entry's editable fields.
 * @param request - Entry id plus the new title, body, tags, and optional category name.
 * @returns The updated entry or a structured failure.
 */
@Remote('update') async update(request: KnowledgeBaseUpdateRequest): Promise<KnowledgeBaseMutationResult>

/**
 * Delete one entry.
 * @param request - Entry id.
 * @returns Success or a structured failure.
 */
@Remote('removeEntry') async removeEntry(request: KnowledgeBaseIdRequest): Promise<KnowledgeBaseMutationResult>

/**
 * Record that the user confirmed one entry is still correct. The entry keeps
 * its id, body, and source; only the verification instant moves forward, which
 * raises its derived confidence so a stale rival loses the injection slot.
 * @param request - Entry id.
 * @returns The updated entry or a structured failure.
 */
@Remote('verify') async verify(request: KnowledgeBaseIdRequest): Promise<KnowledgeBaseMutationResult>

/**
 * Move every entry from one category to another and drop the emptied one.
 * An open set needs this: once names come from the model, the same idea can
 * be filed under two names, and renaming cannot repair that alone.
 * @param request - Category to empty and the category that keeps its entries.
 * @returns Success, or a failure when either category is unknown.
 */
@Remote('mergeCategory') async mergeCategory(request: KnowledgeBaseMergeCategoryRequest): Promise<KnowledgeBaseMutationResult>

/**
 * Rename one category. The id survives, so entries keep their filing; a name
 * that normalizes to another category's name is rejected rather than merged.
 * @param request - Category id and its new display name.
 * @returns Success, or a failure when the category is unknown, the name is empty or too long, or another category already uses it.
 */
@Remote('renameCategory') async renameCategory(request: KnowledgeBaseRenameCategoryRequest): Promise<KnowledgeBaseMutationResult>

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
@Remote('organize') async organize(): Promise<KnowledgeBaseOrganizeResult>

/**
 * Suggest near-duplicate entries: pairs in one scope whose stored vectors
 * reach `semanticThreshold`. Reads rows only, so it never spends a model call
 * and answers the same way whether or not a provider is mounted now. Nothing
 * is merged or deleted; the exact-duplicate pass in `organize` remains the only
 * removal, and this is the fuzzy complement the page can offer as a proposal.
 * @returns Suggested pairs, strongest similarity first.
 */
@Remote('findDuplicates') async findDuplicates(): Promise<KnowledgeBaseDuplicateGroup[]>

/**
 * Capture now, without waiting for a turn to end.
 * @param request - One session id, or nothing to scan the most recent conversations;
 * `force` re-judges a conversation whose content has not changed.
 * @returns Counts describing the pass.
 */
@Remote('capture') async captureNow(request: KnowledgeBaseCaptureRequest): Promise<KnowledgeBaseCaptureResult>
```

Source: [`packages/storage/knowledge-base/src/index.ts`](../../packages/storage/knowledge-base/src/index.ts)

<a id="ctxstorage--storage"></a>

### `ctx.storage` — `Storage`

The storage hub service. Backends register under `backend`; data forms mount under their `StorageForms` key and are reached as `ctx.storage.<form>`.

```ts cordis-catalog
/**
 * Mount a data-form facility on the hub. Mounting is an effect: the
 * returned disposer unmounts the form.
 * @param form - Form key declared in {@link StorageForms}.
 * @param facility - The facility instance to expose.
 * @returns the disposer that unmounts the form.
 */
mount<K extends keyof StorageForms>(form: K, facility: StorageForms[K]): () => void

/**
 * Resolve a mounted data form.
 * @param form - Form key declared in {@link StorageForms}.
 * @returns the mounted facility.
 */
form<K extends keyof StorageForms>(form: K): StorageForms[K]
```

Source: [`packages/storage/storage/src/index.ts`](../../packages/storage/storage/src/index.ts)

<a id="ctxstoragedomain--domainfacility"></a>

### `ctx.storageDomain` — `DomainFacility`

The mounted domain facility. Opens declared domains over routed backends; one facility instance owns the open-domain table and enforces single-open per domain name.

```ts cordis-catalog
/**
 * Open one declared domain. Steps, each failing the whole call: reject a
 * name that is already open (`already-open`); resolve the backend route
 * (`backend-not-found` passes through from the hub); require its `kv` facet
 * (`facet-unsupported`); open the unit projected from the spec (backend
 * `version-mismatch`/`malformed-medium` pass through); load and validate
 * every stored record against the spec's zod schemas (`invalid-record`
 * with the offending table and key — unless the spec declares
 * `invalidRecords: 'backup-and-skip'` and the unit can move documents aside, in
 * which case the failing record is backed up, logged, and skipped);
 * construct the domain.
 *
 * Lifecycle: the CALLER owns the returned handle and closes it via
 * `Domain.close()` (typically as its own `ctx.effect` disposer) — the
 * facility does not tie the domain to any consumer fiber. Domains still
 * open when the facility unmounts are closed by the plugin disposer.
 * @param spec - The domain declaration, typically from `defineDomain`.
 * @returns the opened domain handle, typed by the spec.
 */
async open<S extends DomainSpec>(spec: S): Promise<Domain<S>>

/**
 * Look up an open domain by name, untyped. Diagnostic surface; typed
 * consumers hold the handle returned by {@link open}.
 * @param name - Domain name.
 * @returns the open domain runtime, or `undefined` when not open.
 */
get(name: string): DomainImpl | undefined

/**
 * Close every domain still open on this facility. The unmount path for
 * consumers that never called `Domain.close()` themselves; closing is
 * idempotent, so double-closing an already-closed domain is harmless.
 * @returns resolution after every unit is released.
 */
async closeAll(): Promise<void>
```

Source: [`packages/storage/storage-domain/src/index.ts`](../../packages/storage/storage-domain/src/index.ts)

<a id="domain-events"></a>

### `domain/*` events

<a id="domainchanged--emit"></a>

#### `domain/changed` — emit

A domain record or the global singleton changed, emitted once per write strictly after the backend acknowledged durability. Events of one domain arrive in its write-chain order.

```ts cordis-catalog
/**
 * A domain record or the global singleton changed, emitted once per write
 * strictly after the backend acknowledged durability. Events of one
 * domain arrive in its write-chain order.
 * @param change - domain, table (`''` for global), key (`''` for global),
 * operation discriminant, and on `put` the new snapshot.
 * @mode emit
 */
'domain/changed'(change: DomainChanged): void
```

Source: [`packages/storage/storage-domain/src/events.ts`](../../packages/storage/storage-domain/src/events.ts)

<a id="knowledge-base-events"></a>

### `knowledge-base/*` events

<a id="knowledge-basechanged--emit"></a>

#### `knowledge-base/changed` — emit

A capture pass stored new entries, so an open page can re-read them without waiting for a manual reload.

```ts cordis-catalog
/**
 * A capture pass stored new entries, so an open page can re-read them
 * without waiting for a manual reload.
 * @mode emit
 */
'knowledge-base/changed'(): void
```

Source: [`packages/storage/knowledge-base/src/types.ts`](../../packages/storage/knowledge-base/src/types.ts)
<!-- END GENERATED cordis-surface -->
