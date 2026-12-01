---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-knowledge-base-cross-project-memory

English | [中文](2026-11-27-knowledge-base-cross-project-memory.zh.md)

## Summary

Adds the dsh-knowledge-base-recall, dsh-knowledge-base-capture, and dsh-knowledge-base-rerank source kinds to the message source union, beside the dsh-knowledge-base-organize kind the same plugin already stamped.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-knowledge-base-cross-project-memory
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-13-user-rpc-principal"
    after: "f8a5af1311744b4f768ba66df9fe0889024d8727a5542bad567596ea06aa557c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "a98a51618332fc30e302937c088895a29fb16caf75eb4bcbc002da15a2e907d4"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-13-user-rpc-principal"
    after: "e50522016aa7c5aeebee5424709ac2a29e516afdad14bc2ad8f4357650d9a5cc"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "d0ea175f4ddf0b7305a4df76364113866f24def8193b4eaf8e4b43946389a288"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The knowledge base stamps the user messages it injects, the auxiliary requests it issues, and the spliced inbox entries it produces with these three new source kinds. Existing readers treat source as a label for where a message came from, so an unknown kind still renders the message body and the recorded request text unchanged; new readers never meet the variants in older sessions. Both reader directions stay additive, and no reader branches on the new kinds.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/storage/knowledge-base/tests: 138 tests passed, covering recall injection as user/message on the agent/pre-step slot and its guards, the capture queue with its redaction and its two failure warnings, rerank ordering, its degraded path, and its three skip conditions, and the shipped storage stack composing with the knowledge base through the Loader from a cordis.yml, where a created entry survives a restart of the same JSON root. pnpm exec vitest run packages/storage/tool-knowledge-search packages/client/ui-knowledge-base: 82 tests passed against the same source union.

<a id="dev-note"></a>
## Dev Note

None.
