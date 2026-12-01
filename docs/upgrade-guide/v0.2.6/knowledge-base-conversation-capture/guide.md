---
kind: upgrade-guide
description: "The knowledge base captures entries from finished conversations, its entries gain aliases, and the knowledge_search tool gains a browse mode."
---

# The knowledge base captures conversations instead of importing transcripts

English | [中文](guide.zh.md)

## Change

The organize pass no longer turns session transcripts into entries. Capture owns that work: once a turn ends and the conversation has been quiet for `captureDebounceMs`, one model call extracts up to `maxItemsPerSession` durable items, each tagged `conversation`, and a later pass revisits the same conversation through a per-item slot instead of summarizing it again. A conversation is attempted at most `maxAttempts` times, then left alone until its content changes. Calls beyond `maxCallsPerHour` or `maxCallsPerDay` wait in a queue drained every minute. With no organize model there is no capture at all: nothing is imported, and no raw-transcript entry appears.

Every entry gains a required `aliases` field of at most `maxAliases` model-recorded alternative names. A page write never supplies aliases; an update keeps whatever the entry already carried. The search scorer weighs an alias occurrence like a tag occurrence, at two points, above the one point a body occurrence earns.

`search` may now spend one extra model call. When the organize model is configured and the leading run of hits up to `rerankCandidates` all score one, the call orders those ids and its reply replaces the keyword order for that run. A returned hit still carries its keyword `score`, so the order can disagree with it. `rerankCandidates: 0` disables the call.

The `knowledge_search` tool makes `query` optional. Omitting it browses the visible memory newest-first. Its result gains a required `categories` list of `{ name, entryCount }`, and a new `categoryWeight` config field (default `0`) turns the `categories` argument from a hard filter into a score bonus.

The knowledge base declares eleven new config fields for capture and recall beyond the existing `provider`, `model`, `maxInputBytes`, `maxOutputTokens`, `timeoutMs`, and `maxReclassifyPerPass`. `autoRecall` defaults to `false`, so no turn gains an injected message unless a profile opts in.

## Migration

1. Add `provider` and `model` to the `dsh-knowledge-base` plugin entry to turn capture on. Without them the memory stops growing on its own, and every existing entry stays readable.
2. Leave `autoRecall` off until you have read what a recall injection costs each turn; turn it on per profile, not globally.
3. Rebuild anything that constructs a `KnowledgeBaseEntry` — SDK projections, fixtures, test helpers — to supply `aliases`, and read it where an alternative name should match.
4. Update `knowledge_search` callers that treated `query` as required. Add `categories` handling to anything that parses the result object.
5. Set `categoryWeight` above `0` only when you want a named category to bias ranking rather than restrict it.
6. Expect one additional provider call per weakly matched search; `rerankCandidates: 0` removes it, and a failed rerank silently keeps the keyword order.
7. Confirm capture works by finishing a conversation with enough user text to pass `captureMinChars`, then checking that the new entries carry the `conversation` tag.