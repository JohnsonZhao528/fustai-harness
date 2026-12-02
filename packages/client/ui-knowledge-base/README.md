---
description: "Knowledge page: filter by scope and category, search, organize, and edit local knowledge entries through remote.knowledgeBase."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-knowledge-base

English | [中文](README.zh.md)

## Summary

This package adds the **Knowledge** entry to the sidebar and the page behind it. The page lists entries newest-first with a body preview, scope, category, tags, and the last update time, and it edits them in an inline form above the list. Every read and write goes to the Host [`knowledgeBase`](../../storage/knowledge-base/README.md) service over `ctx.remote.knowledgeBase`.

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

The entry sits in `sidebar.panellist` with order 10, so it comes first after the plugin entry. Selecting it mounts the page under the `knowledge` panel key.

The page shows:

- A search field matching title, body, and tags, a category chip row over the categories the Host reports, a scope chip row — **All scopes**, **User level**, and one chip per project scope the entries carry, horizontally scrollable — and a **New entry** button.
- An **Organize** button beside the title and a hint that the Host also organizes entries automatically; the button first imports recent conversations, then reports how many entries were scanned, imported, reclassified, categorized, re-tagged, and deduplicated, and how many model summaries degraded to raw transcripts. Conversations the pass left out are listed beneath the report with their stored title and reason, each with a **Capture now** button that re-judges that one conversation on demand.
- The inline editor with a scope selector — **User level** or one of the project scopes the entries carry, with every registered workspace always offered — a category selector, title, body, and a comma-separated tag field; new entries default to the user-level scope, **Save** submits, **Cancel** discards the draft, and the editor stays open when the Host rejects the write.
- One card per entry: title, a body preview truncated at 260 characters, the scope badge naming the owning project or **User level**, the category badge, tag chips, the localized update time, the filed reason when the entry carries one, a note when a project-scoped entry identifies no repository, and **Edit**, **Still correct**, and **No longer valid**.

`Retry` appears in the error state and re-reads the list. A mutation announces its outcome above the list and reloads it on success. **Capture now** on a skipped conversation calls `capture` with `force` for that one session and reloads on success, so a conversation a pass left out — including one an earlier pass suppressed by mistake — is recovered without waiting for its content to change. **Still correct** calls `verify`, which refreshes the entry's verification time, and **No longer valid** removes the entry, so a stale captured memory is either confirmed or discarded in one click.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`client/index.ts` registers the `knowledge.base` dictionary and injects the page into `main` with key `knowledge` and into `sidebar.panellist` with the sidebar icon. `knowledge-store.ts` owns a `HostObservable<KnowledgeView>`: the first subscriber starts a read, the last subscriber resets the view, so a reopened page never shows a stale list. The component keeps the search text, the scope filter, the category filter, and the draft as local state; the draft either creates an entry or carries the edited id. The scope chips, the editor's scope selector, and the card badges resolve a registered workspace's title from the standard `useWorkspaces` snapshot, while a project scope no workspace registered is named by the last segment of the directory its entries record, falling back to the raw id. Saving splits the tag field on commas, trims each value, and drops empty ones before the Remote call, which carries the selected scope through; the Host applies its own limits, normalization, and scope defaults. Category chips and the editor selector render the categories the Host returns in the snapshot — one chip per category holding entries, in the Host's order — and label an unrenamed seeded category through the `category.<id>` dictionary keys, falling back to the stored name. The seeded ids and the default category come from the Host's `@deepseek-ai/dsh-knowledge-base/categories` constants. Filtering stays local, and organizing calls the Remote then re-reads the list. The store also re-reads itself when the Host forwards a `knowledge-base/changed` event, so a capture that lands while the page is open appears without a manual reload.

-----

<a id="further-exploration"></a>
## Further Exploration

- [knowledge-base](../../storage/knowledge-base/README.md) — the Host service this page calls.
- [ui-skill-market](../ui-skill-market/README.md) — the sibling page with the same store pattern.
- [client-ui-slots](../ui-slots/README.md) — the slot and observable registration used here.

-----

<a id="model-experience"></a>
## Model Experience

None, as the page renders Host data in the browser and adds nothing to model requests.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No longer valid has no confirmation** — the button removes the entry immediately, and the page keeps no undo.
- **Search covers loaded entries only** — filtering happens in the browser over the current list, so there is no server-side search or pagination.
- **Categories are read-only on the page** — the Host exposes `mergeCategory` and `renameCategory`, but no control calls them yet, so a category the organizer created on its own keeps its chip until something merges it.
- **No tag picker** — tags are typed comma-separated, so spelling variants become separate values and an existing tag cannot be reused with one click.
- **Scope chips follow the entries** — a project scope gets a chip only while an entry carries it, so a registered workspace with no entries has none. A scope whose workspace is not registered is named by the last segment of the directory its entries recorded, or by the raw workspace id when none did.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The page-local `KnowledgeBaseRemote` interface mirrors the generated Remote descriptors; keep method names in step with the Host decorators.

</details>