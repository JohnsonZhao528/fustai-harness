---
kind: upgrade-guide
description: Knowledge base search now blends keyword evidence with local vector similarity when a host mounts ctx.embedding, adds keywordWeight, vectorWeight, and semanticThreshold to its config, and adds the findDuplicates remote method.
---

# Knowledge base search gains semantic recall

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-storage-knowledge-base` now ranks `search` with two signals. `KnowledgeBaseService` reads `ctx.embedding` through `ctx.get`, not `inject`, so a profile without the capability still starts. When a provider reports `state: 'ready'`, the service embeds each entry's title and body as one text, keeps one row per entry in a new `embeddings` table, and adds `vectorWeight` times the cosine between the query and that row to `keywordWeight` times the keyword score. An entry with no keyword evidence is kept only when its cosine reaches `semanticThreshold`, so a literal match still outranks a fuzzy near-match.

Three validated config fields carry that blend: `keywordWeight` (`0`–`10`, default `1`), `vectorWeight` (`0`–`10`, default `1`; `0` asks the provider for nothing), and `semanticThreshold` (`0`–`1`, default `0.7`). Their defaults preserve the previous ranking whenever no provider is mounted.

`KnowledgeBaseSearchHit.score` is now the weighted blend, not a raw keyword count. The TypeScript SDK and `python/` project the same field and need no change.

Two public types are new: `KnowledgeBaseDuplicateEntry { id, title, scope }` and `KnowledgeBaseDuplicateGroup { entries, similarity, generatedAt }`, returned by the new `@Remote('findDuplicates')` method. It groups same-scope entries whose cosine reaches `semanticThreshold` from rows already stored; it never embeds, merges, or deletes, so the caller decides which copy to keep.

The `knowledge_base` domain stays `version: 2` with `compatibleVersions: [1]`. The `embeddings` table joins that version additively, so a unit written before it opens with no rows and the startup backfill supplies them. No committed generation moves or is deleted, and no session format version changes.

Embedding is best-effort. A provider that is `absent`, `pending`, or `failed`, a rejected `embed` call, a short reply, and a vector whose length disagrees with the model's declared `dimensions` each leave the affected entries unrowed; the search falls back to keyword evidence and logs one warning. Reads and writes never wait on a download, and startup skips the backfill when no provider is ready.

## Migration

1. The Web bundle mounts `@deepseek-ai/dsh-embedding-onnx`, so the Web and Desktop profiles start blending vectors on upgrade; a profile that omits it keeps keyword ranking. Existing units need no data migration.
2. On a profile without the provider, follow [Mount the local embedding provider](../local-embedding-provider/guide.md) and confirm `status().state` is `ready`.
3. Expect `knowledge_search` to return entries sharing no word with the query, and expect scores above the keyword scale. Do not compare a score with a fixed keyword threshold.
4. Tune the blend in `cordis.yml`: raise `keywordWeight` or lower `vectorWeight` when exact names must dominate, raise `semanticThreshold` when near-duplicate prose intrudes, and use `vectorWeight: 0` for keyword-only ranking.
5. Add a `findDuplicates` card to the knowledge base page if you want the merge offered; each group is a suggestion, since the method changes nothing.