---
kind: upgrade-guide
description: "v0.3.0 requires maxInputChars on EmbeddingService, so an outside provider that omits it makes the knowledge base index every entry as an empty string."
---

# Embedding providers declare their maximum input length

English | [中文](guide.zh.md)

## Change

`EmbeddingService` in `@deepseek-ai/dsh-embedding` now requires `maxInputChars`, the longest UTF-16 text one `embed` call accepts. The knowledge base reads it and cuts each stored entry's title and body to that length before embedding, so one long entry no longer fails the batch it belongs to.

A provider that omits the member still type-checks against the previous interface but hands the knowledge base `undefined`; it then trims every text to an empty string, and entries captured after the upgrade stop matching semantic search. `@deepseek-ai/dsh-embedding-onnx` reports its `maxInputChars` config and needs no change.

## Migration

1. Add `readonly maxInputChars: number` to every class or object you supply as `ctx.embedding`, initialized from the same value that decides when `embed` rejects an over-long text:

   ```ts
   declare const config: { maxInputChars: number }

   class Provider {
     readonly maxInputChars: number = config.maxInputChars
   }
   ```

2. Keep that value at or below the limit `embed` enforces. A text longer than `maxInputChars` still throws, so reporting a larger value turns a trimmed call into a failed one.
3. Confirm the value after mount: `ctx.embedding.maxInputChars` is a positive integer, and creating an entry longer than it succeeds with the text shortened rather than rejected. Stored rows whose text no longer matches are recomputed by the next embedding pass, so no manual reset is needed.