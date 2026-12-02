---
description: "Built-in knowledge base: durable entries with a title, body, tags, a category reference, and user/project scope behind the knowledgeBase Remote service."
kind: "package-reference"
---

# @deepseek-ai/dsh-knowledge-base

English | [中文](README.zh.md)

## Summary

`knowledgeBase` is the Host service behind the Knowledge page and the cross-project memory. It stores entries with a title, body, tags, a category reference, and a scope in a durable domain, normalizes every write, returns the newest entries first, captures durable facts from finished conversations, and answers relevance-filtered `search` calls whose allowed scopes the caller controls. Each entry also carries the source fields the service derives rather than takes as input: who wrote it, when it was last confirmed, and how confident that makes it. The service normalizes stored entries on startup and on request.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load `knowledge-base` in a Host profile. The page calls the Remote methods `list`, `create`, `update`, `removeEntry`, `verify`, `mergeCategory`, `renameCategory`, `organize`, `capture`, and `findDuplicates` on `ctx.remote.knowledgeBase`; the `knowledge_search` tool calls the in-process `search` member. Each mutation returns `ok: true` with the stored entry, or `ok: false` with one of `invalid`, `not-found`, and `disk`, plus a message the page shows beside the form or the row.

Every write carries a `scope`: the user-level scope, or one project's scope with a `workspaceId`. Reads that must not cross scopes pass `allowedScopes` to `search`; the page-level `list` is unfiltered by design. Without a provider and model pair the service stores, normalizes, and searches, and captures nothing; configure them to enable conversation capture and reclassification. `autoRecall` is off by default: turning it on spends context on every turn, and a wrong match is worse than none. Semantic ranking needs a separate capability: mount `@deepseek-ai/dsh-embedding-onnx` to give `ctx.embedding` a local model, and `search` then also admits entries that share no word with the query. `keywordWeight` and `vectorWeight` scale the two signals, and `semanticThreshold` is the lowest cosine that admits an entry with no keyword evidence; they default to `1`, `1`, and `0.7`. `conflictSimilarity` is the token-overlap ratio at or above which two entries in one scope count as stating the same subject; it defaults to `0.6`, and a value above `1` groups only an equal title or a shared tag.

The service normalizes writes before storing them:

- `title` — trimmed, required, at most 200 characters.
- `content` — at most 200 000 characters; empty bodies are stored as written.
- `tags` — each trimmed, blank and case-insensitively duplicate values dropped, at most 20 tags of at most 40 characters each.
- `aliases` — alternative names a capture model recorded for the item, each trimmed, blank and case-insensitively duplicate values dropped, at most 8. A page write never supplies them; an update keeps whatever the entry already carried.
- `category` — a category display name of at most 40 characters; absent or blank means the default category `other`. The service reuses the category whose normalized name matches and creates a record for a name no category holds.
- `scope` — the user-level scope, or a project scope with a non-empty `workspaceId`; absent falls back to user-level.

The source fields are not write inputs; the service fills them. `source` is `user` for a page create or edit and `capture` for a conversation item; `lastVerifiedAt` is stamped on create, on edit, and by `verify`; and `confidence` is derived from those two alone — `1` for a user-authored entry, `0.75` for a captured entry someone confirmed, `0.5` for a captured entry no one has confirmed — so neither a model reply nor the passage of time moves it. `verify` confirms an entry is still correct and refreshes `lastVerifiedAt`, returning `not-found` for an unknown id; the page's "no longer valid" control removes the entry instead. A captured entry may also carry the `projectId` of the repository it came from and the `scopeReason` the model gave for its scope, and the Host — never the model — decides the scope: only an item the model marked a preference with global scope reaches the user scope, and everything else stays in the session's project, with the working directory itself as `projectId` when that directory matches no registered workspace.

An out-of-range value rejects the whole write with a reason instead of truncating it. Removing an entry needs only its id and returns no entry. `mergeCategory` moves every entry from one category to another and deletes the emptied one; `renameCategory` changes a category's display name while its id, and therefore every entry's filing, survives. Both report `not-found` for an unknown category, and `renameCategory` reports `invalid` when the name is blank, too long, or normalizes to a name another category holds.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The service opens the `knowledge_base` domain and keeps five tables: `entries` keyed by a random UUID, `categories` keyed by a category id, `captures` keyed by a session id, `capture_usage` keyed by a budget window, and `embeddings` keyed by the entry id each row describes. An entry stores its category id; the wire payload adds `categoryName`, read from the category table, so a rename reaches every reader without rewriting entries. `createdAt` is fixed at creation; `update` replaces title, body, tags, category, and scope and moves `updatedAt`. Every stored entry carries its scope as the wire encoding of a user-level or project scope. `list` reads both tables, orders entries by `updatedAt` descending, and returns `categories` — every category with its entry count, ordered by count, then by the seeded order, then by name — plus the read time, so a page can tell a cached payload from a fresh one. `search` scores stored entries against the query with the in-process scorer in `src/search.ts` — three points per title occurrence, two per tag or alias, one per body occurrence — multiplies that by `keywordWeight`, adds `vectorWeight` times the entry's cosine with the query whenever a current row exists, keeps only entries whose scope is in the caller's `allowedScopes`, and returns the top hits with the unmatched-entry total. Closing the Host closes the domain through the registering effect.

Category identity is the normalized name: NFKC, trimmed, whitespace-collapsed, and lowercased. A write resolves the requested display name to the record holding that normalized value and creates one only when none does, so one name cannot become two categories. The six names `user`, `operation`, `project`, `preference`, `reference`, and `other` are seeded as records whose ids equal their names when the category table is empty; a write naming a seeded name still resolves to that id after the record is renamed, so a Client written against the former closed set keeps filing entries where it always did. An entry whose category record is missing reads as `other`. The seeded names and the `./categories` normalization live in `src/categories.ts` so a Client bundle can inline the wire constants instead of importing the service.

The domain is version 2 with a `per-record` layout and `compatibleVersions: [1]`. The previous version stored the whole unit as one document and had no category, capture, budget, or embedding table; a version-1 unit bootstraps into version 2 through the backend's legacy whole-unit read, and the seed above gives every stored category id its record. The `embeddings` table joined that version without a new one, so a unit written before it simply has no rows and the startup pass below supplies them. The SQLite backend reads an exact version and has no compatible-version path, so a version-1 SQLite unit fails loudly instead of upgrading; the JSON backend is the shipped default.

A mounted local embedding provider adds a semantic index. The service reads `ctx.embedding` with `ctx.get` rather than injecting it, because the capability is optional and `absent`, `pending`, and `failed` are ordinary states that leave the store on keyword ranking. It embeds each entry's title and body as one text, cut to the provider's declared `maxInputChars`, through the provider's batched `embed`, and keeps one row per entry in `embeddings`: the vector, the model name, revision, license, and dimensionality that produced it, and a sha256 digest of that same text. A row is reused while the digest, the model name, the revision, and the dimensions all still match, so editing an entry or swapping weights recomputes only the affected rows. Startup makes one backfill pass over the entries with no row or a stale row, sixteen texts per call, and logs how many vectors it wrote. That pass runs against a `pending` provider too, because the mounted provider's `embed` joins the preparation already in flight; it is skipped only when no provider is mounted or the provider reports `failed`, a state no call can fix. `create` and `update` refresh that entry's row, `removeEntry` drops it, and the duplicate merge drops the loser's row with the entry.

At query time one single-text batch gives the query its vector. Cosine ranks the entries whose rows are current, a negative similarity counts as zero, and an entry with no keyword evidence is kept only when its cosine reaches `semanticThreshold`, so literal evidence outranks a fuzzy near-match. Every step is best-effort: a rejected call, an empty reply, or a vector of another length logs a warning and leaves the ranking on keyword evidence, so a model that is missing, still downloading, or mismatched cannot fail or delay a search or a write. `vectorWeight: 0` asks the provider for nothing and reproduces keyword-only ranking exactly. `findDuplicates` groups same-scope entries whose cosine reaches `semanticThreshold` using only the rows already stored; it never embeds, merges, or deletes, so a person decides which copy to keep.

Capture turns finished conversations into entries and needs the organize model. A turn's end starts a `captureDebounceMs` timer for its session, so a burst of turns costs one call; the same timer restarts when the conversation keeps growing. Each pass reads at most the fifty most recent sessions through `ctx.sessionQuery`, sends at most ten of them to the model, and resolves each session's working directory through `ctx.workspaceRegistry` to decide where its entries belong: a match files them in that project's scope and records the workspace path as `projectId`, an unregistered directory files them in a project scope keyed by that directory and records the directory itself, and the model's `kind`, `scope`, and `scopeReason` only steer a stated preference to the user scope — the Host keeps every other item in the session's project. The conversation's identity is a digest of its user and assistant text, stored in `captures` beside the model's slot list, so an unchanged conversation is judged once and never re-summarized. A conversation shorter than `captureMinChars` of user text, or one with no assistant reply, is recorded as suppressed instead of sent, which keeps a clarification-only exchange out of the base. Each captured item carries a slot the model must reuse verbatim on the next pass, plus up to `maxAliases` alternative names a later query may use, which the entry stores as `aliases`: an existing slot whose entry still exists is never rewritten, so a user's edit of a captured entry survives every later pass, while a slot whose entry was deleted is recreated. Item titles, bodies, tags, and aliases pass through `redactSecrets`, which replaces token-shaped and private-key-shaped secrets while keeping the key name of a `key: value` pair, and a pass sums the items it changed in its `redacted` count. Failures are per conversation: the attempt count rises, the error is stored, and once it reaches `maxAttempts` the conversation is left alone until its content changes. `maxCallsPerHour` and `maxCallsPerDay` bound the spend in `capture_usage` windows, and a conversation the budget cannot afford waits in a queue drained every minute rather than being dropped. Absent `sessionQuery`, an unreadable session, or a missing title snapshot only lowers the captured count; none of them fails the pass. A pass never captures the sessions the service seeds itself. Before the first pass the service adopts conversations that predate the `captures` table: for each existing session whose tagged entries carry an origin it rebuilds the capture record, so an upgrade re-uses those slots instead of duplicating the conversation. Every entry a pass creates carries `originSessionIds`, weak references to the sessions it came from, so the page can still name a capture's source after that conversation is gone, while each capture record keeps the conversation's stored title. A pass that stores at least one entry emits `knowledge-base/changed`, and a request may set `force` to re-judge a named conversation whose digest has not changed, resetting its attempt counter so the page can retry one an earlier pass skipped.

`organize` runs the capture pass, then reclassify, then a category consolidation, then the same normalization the startup pass performs. The capture pass reads a transcript only for a conversation no earlier pass handled, or whose last attempt failed or was suppressed as too short, so pressing the button again costs nothing on history already stored; the automatic pass keeps comparing digests as a conversation grows. The capture and reclassify prompts list the store's existing categories most-used first and name six reference dimensions — `user`, `operation`, `project`, `preference`, `reference`, `other` — as the breadth a category should keep: a model reuses a category that already covers the entry and proposes a new short name only when none does, so a pass cannot split the store into per-entry names. A proposed name creates a record only while the categories in use stay under `maxCategories`; past that the entry waits in `other`, while a category a person types on the page is kept as written. Reclassify revisits at most `maxReclassifyPerPass` entries still filed under the default category, newest first, and counts the entries whose category changed; failures skip the entry and never fail the pass. When more than `maxCategories` categories are in use, consolidation makes one model call that maps the narrowest categories to a broader one, moves their entries, and counts the categories that disappeared; a target no stored category holds folds into `other`. Whatever the reply leaves above the limit is folded into `other`, least-used categories first and custom names before seeded ones, so one pass always ends within the limit; a failed or malformed call still performs that folding and never fails the pass. The normalization pass keeps the most recently updated copy of exactly duplicated entries, fills a missing or unknown category with `other`, normalizes tags, and deletes non-seeded category records no entry references, preserving each surviving `updatedAt`.

`autoRecall` is the read side of the same store. When enabled, before the first step of a turn the service searches with that turn's incoming user text across the user scope and the session's project scope, and appends a `user/message` whose source kind is `dsh-knowledge-base-recall` listing up to `recallLimit` titles, categories, and snippets. The injection is a logged session event, so what the model sees is exactly what the transcript records. A failed search injects nothing and never blocks the turn.

A keyword score of one means the query appears once in the body and nowhere in the title, tags, or aliases: the ranking says nothing about which entry answers better. When the organize model is configured and the whole leading run of hits up to `rerankCandidates` sits at that score, `search` makes one bounded rerank call that lists those ids, titles, and snippets, and reorders only them; the model's reply is a JSON `{"order": string[]}` whose producer tag is `dsh-knowledge-base-rerank`. Ids the reply omits keep their keyword order at the end of the run, a failed or timed-out call logs a warning and keeps the keyword order entirely, and an explicit `categories` filter or `rerankCandidates: 0` skips the call. A returned hit keeps its keyword `score`, so the order can disagree with it.

Entries that state the same subject compete. Within one scope, two entries share a subject when their titles normalize equal, when they share a tag, or when their CJK-aware token overlap reaches `conflictSimilarity`; `search` orders such a group by score, then `confidence`, then `updatedAt`, and marks every entry a more authoritative rival outranks as `superseded`. The recall injection names each hit's date and appends `possibly superseded by a newer entry` to a superseded one, so the model can tell a stale memory from a current one without the service deleting either.

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-knowledge-base](../../client/ui-knowledge-base/README.md) — the page that renders and edits these entries.
- [embedding](../embedding/README.md) — the optional local text embedding contract this service reads for semantic ranking.
- [tool-knowledge-search](../tool-knowledge-search/README.md) — the model-facing `knowledge_search` tool over this service.
- [storage-domain](../storage-domain/README.md) — the durable domain this service opens.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the `knowledge_search` tool from [tool-knowledge-search](../tool-knowledge-search/README.md), which reads these entries into requests; through the recall injection when `autoRecall` is on, which prefixes each turn with the best matches; and through capture's, organize's, and rerank's own out-of-band provider calls.

#### KV Cache effect

The `knowledge_search` tool owns the request-prefix cost of returned entries. The recall injection appends one message after the turn's existing messages, so it never rewrites cached history, and capture's, organize's, and rerank's out-of-band calls carry no conversation context.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Semantic ranking needs a mounted provider** — cosine ranking works only when a host mounts `ctx.embedding`; without it the scorer matches literal occurrences and the optional rerank call needs the organize model. There is no full-text index on the Host.
- **Near-duplicate groups are suggestions** — `findDuplicates` compares stored rows only, so an entry with no current row is never offered, and nothing it reports merges itself.
- **Capture needs the organize model** — without a provider and model pair nothing is captured; there is no raw-transcript fallback.
- **Model organization needs explicit configuration** — without a provider and model pair, entries keep the categories they were written with.
- **Tags are free strings** — a renamed or misspelled tag becomes a separate value with no way to merge it.
- **Supersession is a hint** — a `superseded` entry is marked, never deleted, so the model can be shown both; only the page's "no longer valid" control or `removeEntry` deletes one.
- **An unregistered directory is keyed by its path** — entries from a working directory no workspace registered form their own project scope, keyed by that path, so different folders never mix. Registering that directory later gives new captures an id-keyed scope, and entries written before the registration keep the path key as a second group for the same folder.
- **A version-1 SQLite unit does not upgrade** — only the JSON backend reads the previous whole-unit form, so SQLite fails loudly where JSON migrates.
- **No file import or export** — conversations are the only import source; entries cannot be brought in from or written out to files.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`removeEntry` is named to avoid the namespace service member `remove`, which the client mount rejects as a conflict.

</details>