---
kind: upgrade-guide
description: "知识库从结束的会话中捕获记忆，条目新增别名，knowledge_search 工具新增浏览模式。"
---

# 知识库改为从会话中捕获记忆，不再导入原始转录

[English](guide.md) | 中文

## 变更

整理段不再把会话转录变成条目。这项工作归捕获所有：一段轮次结束、且该会话已安静 `captureDebounceMs` 之后，一次模型调用最多抽取 `maxItemsPerSession` 条持久记忆，每条都带 `conversation` 标签；后续段落通过每个记忆项自己的槽位回访同一段会话，而不是再摘要一次。一段会话最多尝试 `maxAttempts` 次，之后除非内容变化否则不再处理。超出 `maxCallsPerHour` 或 `maxCallsPerDay` 的调用进入队列，每分钟抽取一次。没有配置整理模型就完全没有捕获：不导入任何内容，也不会出现原始转录条目。

每个条目都新增必填的 `aliases` 字段，最多 `maxAliases` 个由模型记录的别名。页面写入从不提供别名；更新会保留条目原有的别名。搜索打分器把一次别名出现按标签同等对待，计两分，高于正文一次出现的一分。

`search` 现在可能多花一次模型调用。当配置了整理模型、且 `search` 头部连续的最多 `rerankCandidates` 条命中都得一分时，这次调用会排出这些 id，并用回复的顺序替换这一段内的词法顺序。返回的命中仍携带它的词法 `score`，因此顺序可以与它不一致。`rerankCandidates: 0` 关闭这次调用。

`knowledge_search` 工具把 `query` 改为可选。省略它就是按更新时间倒序浏览可见记忆。它的结果新增必填的 `categories` 清单，元素为 `{ name, entryCount }`；新的 `categoryWeight` 配置字段（默认 `0`）把 `categories` 参数从硬过滤改为打分加成。

知识库在原有的 `provider`、`model`、`maxInputBytes`、`maxOutputTokens`、`timeoutMs`、`maxReclassifyPerPass` 之外新增十一个捕获与回忆配置字段。`autoRecall` 默认为 `false`，因此除非某个 profile 主动开启，轮次不会被注入消息。

## 迁移

1. 给 `dsh-knowledge-base` 插件条目加上 `provider` 与 `model` 才会开启捕获。没有它们，记忆不会自行增长，但每条既有条目仍然可读。
2. 在弄清一次回忆注入每轮花费多少之前保持 `autoRecall` 关闭；按 profile 开启，不要全局开启。
3. 重建所有构造 `KnowledgeBaseEntry` 的地方——SDK 投影、fixture 与测试辅助函数——补上 `aliases`，并在需要匹配别名的地方读取它。
4. 更新把 `query` 当作必填的 `knowledge_search` 调用方。为解析结果对象的代码加上 `categories` 处理。
5. 只有当你希望具名分类影响排序倾向而非限制结果时，才把 `categoryWeight` 设为大于 `0`。
6. 预期每次弱命中搜索会多一次提供方调用；`rerankCandidates: 0` 移除它，重排失败会静默保留词法顺序。
7. 验证捕获是否工作：结束一段用户文本足以超过 `captureMinChars` 的会话，然后检查新条目是否带 `conversation` 标签。