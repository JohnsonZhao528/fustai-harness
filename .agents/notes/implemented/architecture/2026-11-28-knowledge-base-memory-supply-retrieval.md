# Agent Note: Knowledge-base memory supply, retrieval, and freshness

Status: implemented

English | [中文](2026-11-28-knowledge-base-memory-supply-retrieval.zh.md)

## Problem

The knowledge base decides how much a new session inherits from earlier work, and today it underperforms on four independent axes at once.

Supply: `importFromSessions` runs only from `organizeDomain` during service construction, scans at most `MAX_SCANNED_SESSIONS = 50` sessions, imports at most `MAX_IMPORTED_SESSIONS = 10`, and matches already-imported conversations by the model-generated title. A conversation that ends after startup never enters the store, and a title the model rewrites on a later pass creates a duplicate entry.

Organization: `KNOWLEDGE_BASE_CATEGORIES` fixes six categories in source, `isKnowledgeBaseCategory()` rejects any other value on write, and `organize.ts` validates model output with `z.enum(KNOWLEDGE_BASE_CATEGORIES)`. Every workspace therefore shows the same six categories, and the organize model can only choose among them rather than describing what the content is.

Retrieval: `searchScore` counts literal occurrences with title, tag, and content weights; the optional `categories` filter exists in `SearchOptions` but `tool-knowledge-search` never passes it, so the model can neither see the category inventory nor narrow a search by it. There is no semantic matching, so a query phrased differently from the stored text misses.

Triggering and freshness: retrieval happens only when the model elects to call the tool, entries carry no `source` or `lastVerifiedAt`, and duplicate suppression compares the exact tuple `category, scope, lowercased title, content`. A superseded preference therefore keeps the same weight as its replacement, and a paraphrase of an existing entry is stored twice.

Embedding capability is absent from the repository: no package under `packages/llm` exposes an embeddings call, no local inference dependency is declared in any workspace manifest, and the knowledge base is configured against `provider: account` / `model: deepseek-flash`.

## Decision

The work shipped as four phases in order, each independently shippable, with a degradation rule per environment that keeps every profile useful rather than silently reduced to nothing.

Phase 0 measured the choice instead of gating the work. On this repository's own material — 24 entries and 20 paraphrased queries — `bge-small-zh-v1.5` reached hit@3 95% and MRR 0.780, against hit@3 60% and MRR 0.575 for keyword ranking given the best tokenization it could have (token OR plus CJK bigrams); the shipped scorer, which matches the query as one literal string, returned no candidate at all. An injected top-K block depends on hit@3, so 60% to 95% is the gain that justifies 3b. Paraphrases scored 0.79–0.80 cosine against 0.52 for unrelated text, so the same similarity separates near-duplicates near a 0.7 threshold. Whether the existing [`mcp-memory`](../../../../docs/user/guide/mcp-memory.md) integration already covers this need is settled negatively: its reference server is documented as case-insensitive substring matching with no embeddings, and Memorix keeps its own store with its own optional providers, so neither indexes knowledge-base entries. A weak measurement on a replacement model re-embeds the same way; it does not block Phases 1, 2, or 3a.

Phase 1 makes categories data. A `categories` table holds `{ id, name, normalized, createdAt, updatedAt }`; the Host generates the id, the model supplies only a display name, and writes reuse an existing record when the normalized name matches, so "项目信息", "项目资料", and "Project Info" cannot coexist. The organize prompt receives the current inventory ordered by entry count and is instructed to reuse before creating. `KnowledgeBaseEntry` gains `categoryName`, and the client builds its chips from `Snapshot.categories` instead of the source enum. Because an open set has no closed vocabulary, `mergeCategory(from, to)` and `renameCategory(id, name)` are required, not optional.

Phase 2 strengthens retrieval and closes the supply loop.

`tool-knowledge-search` returns the category inventory with entry counts and accepts a `categories` argument, including a browse mode with no query. Category influence ships as a filter first and a small configurable weight second (`categoryWeight`, default `0`), because weighting encodes a model guess about intent and a wrong guess demotes the correct entry.

Automated recall injects the top matches for the current input and workspace scope before a turn begins. This is the only part of the work that adds model-visible input, so it carries a session event per "model-visible ⟺ logged"; the two SDK expected outputs and the keyless snapshot that cover the injected content are outstanding (see Deferred). It ships default-off behind `autoRecall`.

Continuous capture replaces the startup-only import with three triggers: a startup pass over recent root sessions that reads each conversation's log and spends a model call only on those whose recorded digest changed, a `turn/end` listener that debounces per session, and an explicit invocation from the client or a Remote call. Captures are bookkept in a `captures` table keyed by `sessionId` with `{ title, digest, slots, attempts, lastError, suppressed, capturedAt }`; a session that produced no new content costs nothing, and a digest is used only to decide whether to call the model, never to identify entries.

A capture yields `items: [{ slot, title, content, category, tags }]` bounded by `maxItemsPerSession` (default 3), not one summary per conversation. One summary would merge a preference, a procedure, and a project fact into a single row that can only carry one category, which defeats Phase 1.

Item identity is a `slots: [{ slot, entryId, originalTitle }]` map on the capture record, not a hash of the current title. A title-derived key would break exactly when the user renames the entry, because the next capture's title no longer hashes to the stored key: the capture would then create a second entry and leave the edit stranded on the first. `slot` is assigned once when the capture first produces an item and never changes, `originalTitle` is kept only so the client can explain what the row came from, and user-edited title, content, and category are never overwritten.

Whether a conversation is worth capturing is a cheap pre-filter (`captureMinChars`, non-tool-only turns) followed by a `remember: boolean` returned by the same summarization call, so the judgement costs no additional model request. `isSeeded` sessions are always skipped; `origin: 'subagent'` sessions are skipped by default. Skipped sessions are reported with their titles, since a silent skip makes recall defects undiagnosable. A session longer than `maxInputBytes` (default 24,000) is summarized from its head and tail with an explicit omission marker between them, and the prompt forbids deriving items from the omitted text, so a long session cannot produce entries the model only inferred from missing content.

Runtime constraints are part of the design, not an afterthought. Capture is bounded by `maxCallsPerHour` and `maxCallsPerDay`, and both counters are persisted in the same storage domain as `captures` rather than held in process memory: an in-memory counter resets on restart and counts per process, which makes the limit decorative in a desktop app that restarts often and may run more than one window. Work over the limit defers to a queue rather than being dropped. Credentials-shaped strings are redacted before an item is written and counted. A capture failure never propagates into `turn/end`; repeated failures stop after `maxAttempts`. Entries outlive their source sessions, so `originSessionIds` is a weak reference and the entry keeps the source title for display.

Phase 3 adds semantic recall in two parts, split so that the dependency-free half ships regardless of the model outcome.

3a adds no dependency. The capture summarization call also returns synonyms, aliases, and keywords per item, stored in an `aliases` field that keyword ranking scores alongside `tags`, so "包管理器" reaches an entry recording `pnpm`. Aliases are bounded to `maxAliases` per item (default 4) and required to be equivalent to the entry rather than merely related, because a registry model will otherwise attach "监控" and "运维" to every deployment entry and pull unrelated rows into every query. A search with few literal matches then has the organize model rank the retrieved candidates, which repairs ordering without widening recall. Both reuse the existing model configuration and add no new service.

3b adds local embedding with `bge-small-zh-v1.5` (MIT, 512 dimensions; 22.9 MB quantized, 90.5 MB at fp32) through `@huggingface/transformers` (Apache-2.0), running on CPU, with quantized weights as the default because they cost 5 points of hit@1 and 0.026 MRR against fp32 for a quarter of the size. On Node the runtime is `onnxruntime-node` (MIT), since `@huggingface/transformers` exposes no wasm backend outside the browser; it ships all five platform binaries in one 287 MB install with no per-platform packages, publishes no `darwin-x64` binary so Intel macOS stays on 3a, and declares an install script that `strictDepBuilds` denies until `allowBuilds` names it, which leaves pruning unused platform directories to the packaging step. The weight file is not bundled: it downloads into the user data directory on first use, verified against the byte count and sha256 of a checked-in asset manifest and resolved across configured mirror origins because the first download over a single public origin took 830 s for 90 MB, and retrieval falls back to 3a until the file is present or while the device is offline. A `dsh-embedding` capability seam introduces the Service Definition, the local provider, and the knowledge base as consumer; an `embeddings` table stores `{ entryId, model, dimensions, vector, contentHash }` and recomputes only when the content hash or model changes. Ranking becomes `keyword * α + cosine * β` with both coefficients configurable. The same similarity feeds approximate duplicate merging as a suggestion rather than a silent delete, and a fixture set of query-to-entry pairs guards recall quality in a keyless test using a fake provider.

Each embedding row records the model name, version, license, and download date, so an index can name the model that produced it later. Changing the model re-embeds without a schema change, which is why a weak Phase 0 measurement changes only the model choice.

Phase 4 adds `source`, `lastVerifiedAt`, and `confidence` to entries, orders competing entries on the same subject by source authority and last verification, marks possibly superseded memories at injection time, and adds a "still correct / no longer valid" control that updates `lastVerifiedAt` or deletes the entry.

`confidence` is derived rather than generated: it combines the entry's `source`, the age of `lastVerifiedAt`, and whether a user action produced it, so it never asserts a quality the model claimed for itself and never needs re-running when a model changes. A user confirmation outweighs recency for the same subject, and a model-written entry that the user has never seen sorts below a user statement on the same subject.

## Closing the weak points

Four properties the earlier draft left as inherent weaknesses are addressed without vectors or any unverified capability.

Scope assignment is decided by the Host, not by the model. Content kind selects the default: project facts, procedures, and repository conventions stay in the originating workspace scope, and only a stated user preference or an entry the user explicitly marks global may leave it. The organize model may suggest a scope only together with the reason it believes so, and the entry stores that reason. A wrong assignment therefore under-recalls inside one workspace instead of leaking across projects, and the client shows scope so it can be corrected.

Workspace scope is not the same as project scope, and this work does not pretend otherwise. A user with a single workspace directory gets no isolation at all, because every project fact stays in that one scope while every entry outside it is global. Entries therefore carry an optional `projectId` alongside `scope`, resolved from the session `cwd` when it identifies a repository and otherwise left unset, and project facts prefer it: two repositories open from the same workspace stay separated, and a fact with no identifiable project falls back to workspace scope with the limitation stated in the client rather than implied away.

Conflict detection does not wait for Phase 3. At write time, entries in the same scope are flagged as a possible supersession when their normalized titles match, their tags overlap, or their token Jaccard similarity exceeds `conflictSimilarity`. Search and injection order a flagged group by confidence first — a user confirmation outranks recency — and by `updatedAt` second, and an injected item carries its date so the model can prefer the newer statement. Phase 3 replaces the heuristic with cosine similarity and Phase 4 turns a user confirmation into that confidence; neither is required for the ordering to work.

Capture is auditable. `KnowledgeBaseOrganizeResult` reports `skipped` with each session's title and reason, `redacted`, `degraded`, and `deferred`, and the client lists the skipped sessions a person can still act on — a log read failure or one whose automatic attempts ran out — offering capture-now for the latter, so a wrong `remember: false` is recoverable rather than invisible. An asynchronous capture publishes a change notification when it creates an entry, so the page sees it without a manual reload.

Gain is balanced by giving every phase an independently perceptible outcome: Phase 1 adds browsing and category-scoped questions, Phase 2 adds automated recall and continuous supply, Phase 3a adds alias recall and model reranking without a new dependency, Phase 3b adds paraphrase recall and approximate duplicate merging, and Phase 4 resolves superseded preferences. No phase is a prerequisite for another phase's usefulness.

## Environment behaviour

No environment ends up with a feature that either fails or silently does nothing.

| Environment | Supply | Organization | Retrieval |
| --- | --- | --- | --- |
| `web-app` (Web and desktop GUI) | Startup pass, `turn/end` capture, manual organize | Model-created categories | Keyword, category filter, vectors, automated recall |
| `headless` | Startup pass, `turn/end` capture | Model-created categories | Keyword, category filter, vectors, tool-driven search |
| No session access for the service | No capture and no adoption; entries come from the page only | Model-created categories over existing entries | Unchanged |
| No `organizeModel` | Explicit remember and manual creation only | Manual categories; no model naming | Unchanged |
| Embedding model not yet downloaded | Unchanged | Unchanged | Alias and keyword ranking with reranking |
| Embedding runtime unsupported on the platform | Unchanged | Unchanged | Alias and keyword ranking with reranking |
| Quota exhausted | Queue retains pending sessions, client shows the count | Unchanged | Unchanged |
| Offline | Queue retains pending sessions | Unchanged | Alias and keyword ranking; a downloaded model still embeds |
| Two processes on one store | A process-local `capturing` guard; a concurrent pass returns without work, and the store does not serialize writes | Unchanged | Unchanged |
| Older client on the same service | Unchanged | Custom categories render as their id | Unchanged |

Automated recall is the only row that carries cross-package cost: it must be absent, not degraded, when the session service cannot record its injection.

## Upgrade and migration

Phase 1 and Phase 2 share one storage version bump (`version: 2`, `compatibleVersions: [1]`), and the migration runs three steps before any capture pass.

The version bump also changes the unit layout from one whole document to `per-record`. A compatibility declaration alone does not reach version-1 data, because the `single` layout reads an exact version; only the `per-record` layout carries the legacy whole-unit bootstrap that reads the old document into the new records. The seeded six categories cover the distinct `category` values that document holds, so the bootstrap needs no separate backfill pass for them. The SQLite backend reads an exact version and implements no compatible-version path, so a version-1 SQLite unit fails loudly rather than upgrading; the JSON backend is the shipped default, and the SQLite path is a stated limitation until that backend grows the same migration.

Seed `categories` with the six seeded ids, which cover every `category` value the previous schema allowed, so old clients and old entries still resolve. `source` needs no write backfill: it is derived at read time as `capture` when the entry carries the `conversation` tag and `user` otherwise. `originSessionIds` is not recoverable, because a version-1 entry records the tag and not the session id, so adoption keys only entries that already carry the field; an older conversation entry joins no capture record and the next pass deduplicates it only by its exact `category, scope, title, content` tuple. `projectId` stays unset, since the originating repository is not recoverable.

Adoption is idempotent and precedes the first capture pass, so a conversation whose entries carry their origin session is not re-imported by the upgrade itself.

## Alternatives considered

**Keep the fixed six categories and let the model only choose.** This is far cheaper, but it is the current behaviour, and it makes every workspace show the same six labels regardless of content.

**Ship category weighting without a filter mode.** Weighting alone lets a confident but wrong classification demote the correct entry, with no way to observe it. A filter first, weight second, keeps the effect bounded.

**Change the agent loop to invoke retrieval automatically.** Retrieval belongs on an existing extension point; changing `agent-loop` would require an architecture documentation update and would couple memory to the loop's structure rather than to a plugin.

**Continue matching imported conversations by title.** The title is model output and changes between passes, which is the duplication defect this work removes.

**Store one entry per conversation.** Simplest to implement and the reason the categorization work would not pay off; a single row cannot carry several categories.

**Require embeddings for retrieval.** Making semantic recall conditional on a capability the repository lacks would leave retrieval unchanged whenever no model is present; alias scoring and reranking carry 3a on their own, and 3b improves recall without being a prerequisite.

**Ask the account platform for embeddings instead of running a model locally.** The endpoint is unverified, would add per-query network cost and a new credential use, and would make memory retrieval depend on provider availability, while a local model with a permissive license removes all three.

## Testing

Every store, capture, retrieval, upgrade, and client behaviour below is pinned by a keyless test: `packages/storage/knowledge-base/tests/` (`service`, `scope`, `search`, `rerank`, `embed`, `loader-composition`), `packages/storage/embedding/tests/`, `packages/storage/embedding-onnx/tests/` (`model`, `recall`, `installer`, `download-error`, `model-sources`, `plugin`, `real-weights`), `packages/storage/tool-knowledge-search/tests/index.spec.ts`, and `packages/client/ui-knowledge-base/tests/`.

- Re-running a capture pass over unchanged sessions writes nothing and makes no model request; appending a turn updates the existing entry rather than creating a second one.
- A conversation containing a preference, a procedure, and a project fact produces up to `maxItemsPerSession` entries with distinct categories, and a later capture does not overwrite a field the user edited.
- Renaming an entry and then capturing the same session again updates that entry through its `slot` rather than creating a second one, and the client still shows what the row came from.
- Aliases stay within `maxAliases` per entry, and a broad term that is related rather than equivalent does not pull an unrelated entry into the top results.
- A deleted entry is not recreated by any trigger, and a session that exceeds `maxAttempts` stops being retried with a recorded reason.
- An upgrade from the previous storage version seeds categories, adopts conversation entries that carry `originSessionIds`, and leaves the entry count unchanged after the first startup pass; a conversation entry written before that field existed joins no capture record and is deduplicated only by its exact text.
- Category reuse, merge, and rename leave exactly one record per normalized name, and no entry references a missing category.
- Search returns the category inventory, honors a `categories` argument, and a paraphrase query reaches an entry through aliases under 3a and through cosine similarity under 3b while literal matching misses it; with the model absent, the same query degrades to keyword results without an error.
- A missing or mismatched weight file leaves retrieval on 3a, downloads only when enabled, and never blocks a search; an offline device with a cached model still embeds.
- Capture never rejects or delays `turn/end` on model failure, and quota exhaustion defers rather than discards.
- Quota counters survive a restart and are shared across processes, so the recorded call count after a restart resumes rather than beginning again.
- Redaction prevents a credential-shaped string from reaching storage, and a disabled `capture.enabled` reads no session and creates no entry.
- A model-suggested global scope does not apply to a project fact, a stated user preference becomes global, and the stored reason lets the client show why.
- Two repositories open from one workspace keep their project facts separate through `projectId`; a fact with no identifiable project stays in the workspace scope and the client states the reduced isolation rather than implying it.
- Two entries on the same subject in one scope are ordered by confidence first and `updatedAt` second at search and injection, and an injected item carries its date; the same holds with no embedding provider present.
- A skipped session appears with its title and reason and can be captured on demand, and a capture written asynchronously becomes visible without a manual reload.
- The session-format change this work introduced — the capture, recall, and rerank message source kinds — is recorded under `docs/persistence-changes/` with the required persistence-type acknowledgement, while the storage-domain version bump that adds tables is recorded in the upgrade guide; package READMEs plus JSDoc state the new fields, triggers, and configuration in both languages.

## Consequences

Four phases bought recall that keyword matching cannot reach and supply that no longer depends on a single startup scan, at the cost of new obligations the implementation carries.

Model-created categories can fragment: normalization plus a merge control bounds the damage but cannot prevent two names for the same subject from coexisting for a while. Category weighting is a model guess about intent, so a wrong guess demotes the correct entry; the default `categoryWeight` of `0` and the filter-first order limit that exposure.

Embedding runs locally, which moves the cost from money to disk and distribution. A weight file that ships inside the installer inflates every download for a feature most users never enable, so it downloads on demand and needs a hash check, a cache directory, and an offline story; the runtime arrives as one 287 MB all-platform install rather than the per-platform packages the native addon uses, so the packaging step prunes it and Intel macOS keeps the keyword-and-alias path.

Model quality is assumed rather than proven, and a Chinese-first model may fit a mixed-language corpus less well than expected. Phase 0 measured recall before any index existed, and because model identity is stored per vector row, a better model replaces the choice without a migration.

License compliance is a continuing obligation, not a one-time check. The weight file, the runtime, and the tokenizer each carry their own terms, and a pinned model can change cards upstream, so the recorded name, version, license, and download date are what let a shipped build state what it uses.

Continuous capture spends model calls on every active session and adds storage writes that no user request triggered. Quota limits keep the cost bounded but convert it into latency, which is why the queue is observable rather than silent and why the counters outlive the process that recorded them.

Automated recall is the only model-visible change: it costs tokens on every turn, invalidates prompt caching for the injected block, and requires both SDKs to be updated together. Shipping it default-off keeps the blast radius measurable.

Cross-project memory is a privacy surface. Content written under one workspace becomes reachable from another, so redaction and the disable switch are load-bearing rather than defensive extras. `projectId` narrows the surface only where a repository is identifiable; single-workspace use still has no isolation between two projects opened from the same directory, and the client says so instead of leaving the user to assume otherwise.

Adoption correctness is a one-shot hazard. A non-idempotent adoption pass during upgrade duplicates historical entries, and no later pass distinguishes those duplicates from genuine ones.

## Deferred

Automated recall logs its injected block, so the model-visible input is reconstructable from the session record. The two artifacts the released-session policy expects for it — the keyless recorded-session snapshot and the matching expected outputs in both SDKs — are not produced yet, because each needs a real provider key and this environment has none. They remain outstanding rather than decided against.
