---
description: "The model-facing knowledge_search tool over the cross-project knowledge base: per-call scope resolution, user-level plus project memory, and count-capped relevance results, for users and maintainers choosing, configuring, or debugging the tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-knowledge-search

English | [中文](README.zh.md)

## Summary

`dsh-tool-knowledge-search` registers the `knowledge_search` tool, the model's read path into the built-in knowledge base: one query returns the most relevant durable notes, decisions, and preferences, and a call without a query browses what the memory holds. Scope resolution lives in the tool: every call searches the user-level memory plus the calling session's project memory, so one workspace never reads another workspace's entries. The tool is read-only and concurrency-safe; writes and organization stay on the Knowledge page.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin in any composition that also mounts `knowledge-base` (the `ctx.knowledgeBase` provider), a tool registry, working-directory resolution, and the workspace registry; it only reads through the service, so it needs no other setup. All three config fields have schema defaults.

```yaml
- name: '@deepseek-ai/dsh-tool-knowledge-search'
```

| Field | Default | Meaning |
|---|---|---|
| `maxResults` | 8 | Entries one search returns; accepted range 1–50 |
| `timeoutMs` | 10 000 | End-to-end deadline in milliseconds for one call; accepted range 1 000–60 000 |
| `categoryWeight` | 0 | Score bonus for entries in a named category; 0 keeps `categories` a hard filter |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-knowledge-search) is the exhaustive source for the accepted fields.

### Scope rules

Each call builds the allowed-scope list: always the user-level scope, plus `{ kind: 'project', workspaceId }` when the calling session's working directory resolves to a workspace through `ctx.workspaceRegistry`. The knowledge base filters entries to those scopes server-side. Sessions without a working directory (non-agent callers) search the user-level memory only.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers one tool through `defineTool`. `execute` resolves the session's working directory, resolves a workspace, reads the category inventory through `ctx.knowledgeBase.categories()`, maps each requested category name or id to a category id, and calls `ctx.knowledgeBase.search(query ?? '', { allowedScopes, categories, categoryWeight, limit })`. A workspace-resolution failure logs a warning and falls back to the user-level scope — the user-level memory is never hidden by a broken lookup. An unknown category name rejects the call with the available names listed, because guessing one silently returns an empty memory. Rendering is pure: a `Categories with entry counts: <name> (<n>), …` header, then either the hit lines, the visible-entry list in browse mode, or one of the empty-state sentences.

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema

#### What the model sees

The model sees the generated [`knowledge_search` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-knowledge-search): an optional `query` string and an optional `categories` list of category names. Omitting `query` browses the memory newest-first, which is how the model discovers what exists before it searches; the result always names the categories it could filter by, so a later call can narrow without guessing. The tool description says what the tool recalls and which scopes it searches. The knowledge base may reorder a weakly matched result before the model sees it, which spends one auxiliary model call and never changes which entries the call returns.

#### Token effect

Fixed schema cost on every request where the tool is visible.

#### KV Cache effect

Prefix-stable while the definition and visibility are unchanged.

### Tool-call history and result

#### What the model sees

Success returns the structured `{ results, categories, total, truncated }` output; the model-facing render starts with the `Categories with entry counts: …` inventory and continues with a count header plus one `- <title> [<category>] <snippet>` line per hit, with `<n> of <total> matching entries:` when the hit list is capped by `maxResults`. A call without `query` renders `N visible entries:` and the same hit lines, so browsing reads like searching. An empty match renders `No matching knowledge base entries.` and an empty memory says so. A category the store does not have fails the call with `unknown category "<name>"; available categories: …`, which the runtime reports as an error result. Failures otherwise surface as the search service's errors, and a workspace lookup failure never fails the call — it only narrows the scopes.

#### Token effect

Token growth scales with the returned hit list; the call arguments are one query string.

#### KV Cache effect

Append-only; result content follows the reusable request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only** — the tool searches and never writes; entry creation, editing, and organization stay on the Knowledge page.
- **Keyword ranking with optional model reranking** — ranking is the knowledge base's in-process scorer; there is no semantic or full-text index. When the knowledge base has an organize model configured and the top hits all score one content occurrence, the knowledge base reorders them with one bounded rerank call, so a `knowledge_search` result's order can disagree with the scores it reports.
- **Degraded scope on lookup failure** — a workspace-resolution error keeps only the user-level results and logs a warning instead of failing the call.
- **Project memory needs a resolvable workspace** — sessions without a working directory, or a directory outside every registered workspace, see user-level memory only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Scope resolution mirrors the knowledge-base service's `allowedScopes` normalization: a workspace lookup failure narrows to user-level results instead of failing the call.

</details>
