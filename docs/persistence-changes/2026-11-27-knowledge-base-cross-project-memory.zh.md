---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-27-knowledge-base-cross-project-memory

[English](2026-11-27-knowledge-base-cross-project-memory.md) | 中文

## 概述

在消息 source union 中新增 dsh-knowledge-base-recall、dsh-knowledge-base-capture 与 dsh-knowledge-base-rerank 三种来源种类，与同一插件已有的 dsh-knowledge-base-organize 并列。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

知识库注入的用户消息、发出的辅助请求和生成的 spliced inbox 条目都会打上这三种新来源标记。既有读取方把 source 仅当作消息出处标签，遇到未知种类仍照常渲染消息正文与记录的请求文本；新读取方读取旧会话时不会遇到这些变体。两个读取方向都是纯增量，且没有读取方依据新种类分支。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/storage/knowledge-base/tests：138 个测试通过，覆盖 recall 在 agent/pre-step 槽位以 user/message 注入及其各项守卫、捕获队列的脱敏与两条失败告警、重排的排序与降级路径与三种跳过条件，以及随附的存储栈与知识库经 Loader 依 cordis.yml 组合启动、新建条目在同一 JSON root 重启后仍然存在。pnpm exec vitest run packages/storage/tool-knowledge-search packages/client/ui-knowledge-base：82 个测试针对同一 source union 通过。

<a id="dev-note"></a>
## 开发备注

无。
