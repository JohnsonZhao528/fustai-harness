---
description: "面向模型的 knowledge_search 工具：基于跨项目知识库的逐次调用 scope 解析、用户级加项目级记忆、按相关度限量返回，供选择、配置或调试该工具的用户和维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-knowledge-search

[English](README.md) | 中文

## 概述

`dsh-tool-knowledge-search` 注册 `knowledge_search` 工具，是模型读取内置知识库的唯一路径：一次查询返回最相关的长期笔记、决策与偏好，而不带查询的调用则浏览知识库里存了什么。scope 解析在工具层完成：每次调用同时搜索用户级记忆与调用会话的项目级记忆，因此一个 workspace 永远读不到另一个 workspace 的条目。工具只读且并发安全；写入与整理都留在知识库页面。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在同样挂载 `knowledge-base`（即 `ctx.knowledgeBase` 提供方）、工具注册表、工作目录解析与 workspace 注册表的组合中挂载该插件；它只通过服务读取，无需其他配置。三个配置字段都有 schema 默认值。

```yaml
- name: '@deepseek-ai/dsh-tool-knowledge-search'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxResults` | 8 | 单次搜索返回的条目数；接受范围 1–50 |
| `timeoutMs` | 10 000 | 单次调用的端到端超时毫秒数；接受范围 1 000–60 000 |
| `categoryWeight` | 0 | 命中具名分类条目的打分加成；为 0 时 `categories` 保持硬过滤 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-knowledge-search)是字段全集的权威来源。

### Scope 规则

每次调用构建允许 scope 列表：始终包含用户级 scope；当调用会话的工作目录经 `ctx.workspaceRegistry` 解析到某个 workspace 时，再追加 `{ kind: 'project', workspaceId }`。知识库在服务端按这些 scope 过滤条目。没有工作目录的会话（非 agent 调用方）只搜索用户级记忆。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

插件通过 `defineTool` 注册一个工具。`execute` 解析会话工作目录、解析 workspace、经 `ctx.knowledgeBase.categories()` 读取分类清单、把每个请求的分类名或 id 映射成分类 id，然后调用 `ctx.knowledgeBase.search(query ?? '', { allowedScopes, categories, categoryWeight, limit })`。workspace 解析失败会记录 warning 并回退到用户级 scope——查找损坏永远不会隐藏用户级记忆。分类名无法解析时调用被拒绝并列出可用名称，因为靠猜会静默返回空记忆。渲染是纯函数：先是 `Categories with entry counts: <name> (<n>), …` 表头，随后是命中行、浏览模式下的可见条目清单，或某句空状态文案。

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

模型看到生成的 [`knowledge_search` schema](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-knowledge-search)：一个可选的 `query` 字符串与一个可选的分类名列表 `categories`。省略 `query` 就是按更新时间倒序浏览记忆，这是模型先看清有什么、再去搜索的方式；结果总会列出可用来过滤的分类，因此后续调用无需猜测就能收窄。工具描述说明该工具回忆什么、搜索哪些 scope。知识库可能在模型看到结果前重排一次弱命中，这会花费一次辅助模型调用，但不会改变该调用返回哪些条目。

#### token 效果

工具可见的每个请求都有固定的 schema 开销。

#### KV Cache 效果

定义与可见性不变时前缀稳定。

### 工具调用历史与结果

#### 模型看到什么

成功返回结构化 `{ results, categories, total, truncated }` 输出；面向模型的渲染是分类清单表头，加计数表头（命中数被 `maxResults` 截断时为 `<n> of <total> matching entries:`），再每条命中一行 `- <title> [<category>] <snippet>`；省略 `query` 时渲染可见条目清单。有可见条目却没有命中时表头是 `No entries matched "<query>".`，记忆为空时是 `No matching knowledge base entries.`。失败以工具层的错误呈现；workspace 查找失败不会让调用失败——只会收窄 scope。

#### token 效果

token 增长与返回的命中列表成正比；调用参数只是一个查询字符串。

#### KV Cache 效果

只追加；结果内容跟随可复用请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读** —— 工具只搜索不写入；条目的创建、编辑与整理都留在知识库页面。
- **词法排序加可选模型重排** —— 排序是知识库的进程内打分器；没有语义或全文索引。当知识库配置了整理模型且头部命中都只有一分正文命中时，知识库会用一次有界的重排调用重排它们，因此 `knowledge_search` 结果的顺序可能与它报告的分数不一致。
- **查找失败时 scope 降级** —— workspace 解析错误只保留用户级结果并记录 warning，而不是让调用失败。
- **项目级记忆需要可解析的 workspace** —— 没有工作目录的会话，或目录不在任何已注册 workspace 内的会话，只能看到用户级记忆。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

scope 解析与知识库服务的 `allowedScopes` 规范化保持一致：workspace 解析失败时收窄为用户级结果，而不是让调用失败。

</details>
