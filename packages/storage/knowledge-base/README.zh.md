---
description: "内置知识库：在 knowledgeBase Remote 服务后保存带标题、正文、标签、分类引用与用户/项目 scope 的持久条目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-knowledge-base

[English](README.md) | 中文

## 概述

`knowledgeBase` 是「知识库」页面与跨项目记忆背后的 Host 服务。它把带标题、正文、标签、一个分类引用与一个 scope 的条目保存在持久领域中，规范化每次写入，优先返回最新的条目，从已结束的对话中捕获值得长期保留的事实，并按调用方给定的允许 scope 回答相关度过滤的 `search` 调用。每个条目还带服务派生（而非接收）的来源信息：谁写的、何时最后一次被确认，以及由此得到的可信度。服务在启动时与收到请求时都会整理已保存的条目。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Host profile 中加载 `knowledge-base`。页面通过 `ctx.remote.knowledgeBase` 调用 `list`、`create`、`update`、`removeEntry`、`verify`、`mergeCategory`、`renameCategory`、`organize`、`capture` 与 `findDuplicates`；`knowledge_search` 工具调用进程内的 `search` 成员。每次变更返回带已保存条目的 `ok: true`，或返回 `ok: false` 与 `invalid`、`not-found`、`disk` 之一，并附带页面显示在表单或行旁的消息。

每次写入都带 `scope`：用户级 scope，或带 `workspaceId` 的某一个项目 scope。不能跨 scope 的读取把 `allowedScopes` 传给 `search`；页面级的 `list` 有意不做过滤。缺少 provider 与 model 配对时，服务仍会存储、规范化与搜索，但完全不捕获；配置两者即可启用对话捕获与重分类。`autoRecall` 默认关闭：开启它会每轮都消耗上下文，而一次错误的匹配比不匹配更糟。语义排序另需一项能力：宿主挂载 `@deepseek-ai/dsh-embedding-onnx` 给 `ctx.embedding` 一个本地模型后，`search` 才会收录与查询没有任何共同词的条目。`keywordWeight` 与 `vectorWeight` 分别缩放两路信号，`semanticThreshold` 是能收录零词法证据条目的最低余弦；三者默认 `1`、`1` 与 `0.7`。`conflictSimilarity` 是同 scope 内两条条目被视为陈述同一主题的 token 重叠比例下限；默认 `0.6`，大于 `1` 时只有标题归一化相等或共享标签才会归为一组。

服务在保存前规范化写入：

- `title` — 去除首尾空白，必填，最长 200 个字符。
- `content` — 最长 200 000 个字符；空正文按原样保存。
- `tags` — 逐个去除首尾空白，丢弃空值与大小写不敏感的重复值，最多 20 个标签，每个最长 40 个字符。
- `aliases` — 捕获模型为该记忆项记下的别名，逐个去除首尾空白，丢弃空值与大小写不敏感的重复值，最多 8 个。页面写入从不提供它；更新会保留条目原有的别名。
- `category` — 最长 40 个字符的分类展示名；缺省或为空表示默认分类 `other`。服务复用归一化名相同的分类，并为任何分类都不持有的名字新建记录。
- `scope` — 用户级 scope，或带非空 `workspaceId` 的项目 scope；缺省回退为用户级。

来源不是写入输入，而由服务填入。页面创建或编辑的条目 `source` 为 `user`，对话捕获的条目为 `capture`；`lastVerifiedAt` 在创建、编辑以及 `verify` 时打点；`confidence` 只由这两项派生——用户撰写的条目为 `1`，被确认过的捕获条目为 `0.75`，从未被确认的捕获条目为 `0.5`——因此模型回复与时间流逝都不会改变它。`verify` 确认条目仍然正确并刷新 `lastVerifiedAt`，对未知 id 返回 `not-found`；页面的「不再有效」控件则改为删除该条目。捕获条目还可能带它来源仓库的 `projectId` 与模型为 scope 给出的 `scopeReason`，而 scope 由 Host 而非模型决定：只有被模型标为 preference 且 scope 为 global 的项进入用户级 scope，其余都留在会话所属项目内，工作目录不匹配任何已注册 workspace 时以该目录自身作为项目 scope 的键与 `projectId`。

超出范围的值会以原因拒绝整次写入，而不是截断。移除条目只需 id，且不返回条目。`mergeCategory` 把一个分类的全部条目移到另一个分类并删除被清空的分类；`renameCategory` 只改分类的展示名，id 因而每个条目的归档都不变。两者对未知分类返回 `not-found`；`renameCategory` 在名字为空、过长或归一化后与另一个分类同名时返回 `invalid`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

服务打开 `knowledge_base` 领域，并保留五张表：以随机 UUID 为键的 `entries`、以分类 id 为键的 `categories`、以会话 id 为键的 `captures`、以配额窗口为键的 `capture_usage`、以条目 id 为键的 `embeddings`。条目保存分类 id；wire 载荷另加 `categoryName`，读取自分类表，因此改名无需重写条目即可让所有读取方看到。`createdAt` 在创建时固定；`update` 替换标题、正文、标签、分类与 scope 并推进 `updatedAt`。每条已存条目都以 wire 编码携带其 scope——用户级或项目级。`list` 读取两张表，按 `updatedAt` 降序排序条目，并返回 `categories`——每个分类及其条目数，先按条目数、再按播种顺序、最后按名称排序——以及读取时间，页面据此区分缓存载荷与最新读取。`search` 用 `src/search.ts` 的进程内打分器对条目与查询打分——标题每次出现三分、标签或别名每次出现两分、正文每次出现一分——把该分数乘上 `keywordWeight`，并在该行仍然有效时加上 `vectorWeight` 乘以该条目与查询的余弦，只保留 scope 在调用方 `allowedScopes` 内的条目，返回头部命中与未匹配条目总数。关闭 Host 时通过注册的 effect 关闭领域。

分类身份由归一化名承担：NFKC、去除首尾空白、折叠空白、转小写。写入把请求的展示名解析到持有该归一化值的记录，仅在没有记录时才新建，因此同一个名字不会分裂成两个分类。分类表为空时播种 `user`、`operation`、`project`、`preference`、`reference` 与 `other` 六条记录，其 id 与名字相同；即使记录被改名，写入种子名字仍解析到该 id，因此按旧封闭取值集编写的客户端依旧把条目归到原处。分类记录缺失的条目读作 `other`。种子名字与 `./categories` 归一化位于 `src/categories.ts`，客户端包可以内联协议常量，而不必导入整个服务。

领域为 version 2，layout 为 `per-record`，`compatibleVersions: [1]`。上一版本把整个单元存成单个文档，且没有分类、捕获、配额或向量表；version-1 单元经后端的旧式整单元读取引导为 version 2，上面的播种为每个已存分类 id 补上记录。`embeddings` 表在同一个 version 内加入，因此早于它写入的单元只是没有行，由下面的启动段补齐。SQLite 后端按精确版本读取、没有兼容版本路径，因此 version-1 的 SQLite 单元会响亮失败而不是升级；JSON 后端是默认发行组合。

挂载本地 embedding 提供方会为知识库加上语义索引。服务用 `ctx.get` 读取 `ctx.embedding` 而不注入它，因为这项能力是可选的，而 `absent`、`pending` 与 `failed` 都是让存储停留在词法排序的正常状态。服务把每个条目的标题与正文合成一段文本，按提供方声明的 `maxInputChars` 截断，经提供方的批量 `embed` 向量化，并在 `embeddings` 中为每个条目保存一行：向量，产出它的模型名、revision、license 与维度，以及同一段文本的 sha256 摘要。只要摘要、模型名、revision 与维度仍然相符，该行就复用，因此编辑条目或更换权重只会重算受影响的行。启动时对没有行或行已过期的条目跑一段回填，每次调用送十六条文本，并记录写入了多少向量。这段回填在提供方处于 `pending` 时同样执行，因为已挂载提供方的 `embed` 会等待正在进行的准备完成；只有未挂载提供方、或提供方报告 `failed`（任何调用都无法修复）时才整段跳过。`create` 与 `update` 刷新该条目自己的行，`removeEntry` 删除它，重复条目合并随条目一并删除败者那一行。

查询时一次单文本批量调用给出查询向量。余弦为行仍然有效的条目排序，负的相似度按零计算，没有词法证据的条目只有在余弦达到 `semanticThreshold` 时才被保留，因此字面证据优先于模糊的近似匹配。每一步都是尽力而为：调用被拒、回复为空或向量长度不符都只记一条警告，并把排序留在词法证据上，所以缺失、仍在下载或彼此不匹配的模型都不会让搜索或写入失败或变慢。`vectorWeight: 0` 不向提供方请求任何东西，并精确复现纯词法排序。`findDuplicates` 只用已经保存的行，把同 scope 内余弦达到 `semanticThreshold` 的条目分组；它从不向量化、从不合并、从不删除，保留哪一份由人决定。

捕获把已结束的对话变成条目，且必须有整理模型。一轮结束时为该会话启动 `captureDebounceMs` 计时器，因此一串连续的轮次只花一次调用；对话继续增长时同一个计时器会重新开始。每段最多通过 `ctx.sessionQuery` 读取最近五十个会话、最多送十个给模型，并用 `ctx.workspaceRegistry` 解析该会话的工作目录来决定条目的归属：匹配到 workspace 时归入该项目 scope 并以该 workspace 路径作为 `projectId`，未匹配时以该目录为键建项目 scope 并以该目录作为 `projectId`，模型的 `kind`、`scope` 与 `scopeReason` 只用于把一个明确声明的 preference 导向用户级 scope——其余项 Host 都留在会话所属项目内。一段对话的身份是它的用户与助手文本的摘要（digest），与模型的槽位列表一起存在 `captures` 中，因此未变化的对话只判定一次、绝不重复摘要。用户文本少于 `captureMinChars`、或没有助手回复的对话会被记为已抑制而不送模型，这样纯粹的澄清式问答不会进入知识库。每个捕获项都带一个模型必须在下一段逐字复用的槽位，以及最多 `maxAliases` 个后续查询可能用到的别名，别名存进条目的 `aliases`：槽位对应条目仍存在时绝不重写，因此用户对已捕获条目的编辑能挺过之后每一段；槽位对应条目被删时则会重建。项的标题、正文、标签与别名都经过 `redactSecrets`，它替换形似 token 与私钥的机密，同时保留 `key: value` 对中 key 的名字，一段结束会把被改动过的项计入 `redacted` 数。失败按会话隔离：尝试次数上升、错误被保存，一旦达到 `maxAttempts`，该对话在其内容变化前不再被处理。`maxCallsPerHour` 与 `maxCallsPerDay` 在 `capture_usage` 窗口中约束开销，配额付不起的会话进入每分钟排空一次的队列，而不是被丢弃。`sessionQuery` 缺席、会话不可读或标题快照缺失只会减少捕获数，都不会使整段失败。一段捕获绝不会处理服务自身预置的种子会话。首次捕获之前，服务会收编早于 `captures` 表存在的对话：对那些仍存在、且其带对话标签的条目带有来源的会话，重建捕获记录，因此升级后会复用这些槽位而不是重复收编同一段对话。捕获段创建的每个条目都带 `originSessionIds`——指向其来源会话的弱引用，因此即使该会话已不存在，页面仍能说出捕获的来源，同时每条捕获记录保留对话的已存标题。一段只要有条目被存储就发出 `knowledge-base/changed`；请求可带 `force` 对摘要未变的一个指名对话重新判定，并重置其尝试计数，让页面能挽回早前一段跳过的对话。

`organize` 先跑捕获段，再重分类，然后收敛分类，最后执行与启动段相同的规范化。捕获段只对没有任何一轮处理过的会话读取对话，上次失败或因为太短被抑制的会话仍会重读，因此对已经存好的历史再点按钮几乎不花调用；自动捕获仍会随会话变长比较摘要。捕获与重分类的提示词按条目数从多到少列出存储里已有的分类，并把 `user`、`operation`、`project`、`preference`、`reference`、`other` 六个维度当作分类应有的宽度参照：模型优先复用已经覆盖该条目的分类，只有没有一个覆盖时才提出一个新的短名，因此一次整理不会把存储打散成按条目自造的名字。新名字只在用着的分类仍少于 `maxCategories` 时才建立记录，越过上限的条目留在 `other` 等待收敛，而人在页面上写的分类名按原样保留。重分类按更新时间从新到旧回访最多 `maxReclassifyPerPass` 条仍停留在默认分类 `other` 中的条目，并计入分类发生变化的条目数；失败会跳过该条目，绝不使整段失败。当用着的分类多于 `maxCategories` 时，收敛段发起一次模型调用，把最窄的分类并进更宽的分类、移动它们的条目，并计入被并掉的分类数；回复指向存储里不存在的分类时并入 `other`。模型回复之后仍超出上限的部分会并入 `other`——先并入条目最少的分类，且自定义分类先于种子分类——因此一次整理必定收敛到上限内；模型调用失败或回复不合法时仍执行这段合并，绝不使整段失败。规范化段保留完全重复条目中最近更新的一条，把缺失或未知分类补为 `other`，规范化标签，并删除不再有条目引用的非种子分类，保留存活条目各自的 `updatedAt`。

`autoRecall` 是同一存储的读取侧。开启后，在一轮的第一步之前，服务用该轮传入的用户文本跨用户 scope 与该会话的项目 scope 搜索，并追加一条 source kind 为 `dsh-knowledge-base-recall` 的 `user/message`，列出最多 `recallLimit` 条标题、分类与片段。注入本身是会被记录进会话的事件，因此模型看到的内容与转写记录完全一致。搜索失败不注入任何内容，也绝不阻塞该轮。

词法得分为一分意味着查询只在正文出现一次，标题、标签与别名里都没有：这个排序说明不了哪一条更能回答问题。配置了整理模型、且 `search` 头部连续的最多 `rerankCandidates` 条命中都停在这一分时，`search` 发起一次有界的重排调用，列出这些命中的 id、标题与片段，只重排它们；模型的回复是 JSON `{"order": string[]}`，其生产方标记为 `dsh-knowledge-base-rerank`。回复漏掉的 id 回到这段末尾保持词法顺序；调用失败或超时只记一条警告并完全保留词法顺序；显式的 `categories` 过滤或 `rerankCandidates: 0` 跳过调用。返回的命中仍携带它的词法 `score`，因此顺序可以与它不一致。

陈述同一主题的条目会相互竞争。同一 scope 内，两条条目在标题归一化相等、共享一个标签、或（含中日韩字符的）token 重叠达到 `conflictSimilarity` 时视为同主题；`search` 对这样一组按 score、再按 `confidence`、再按 `updatedAt` 排序，并把被更权威对手压过的每条条目标为 `superseded`。召回注入为每条命中标注日期，并在被取代的命中后追加 `possibly superseded by a newer entry`，让模型能区分过期与当前记忆，而服务并不删除任何一条。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [ui-knowledge-base](../../client/ui-knowledge-base/README.zh.md) — 渲染并编辑这些条目的页面。
- [embedding](../embedding/README.zh.md) — 本服务为语义排序读取的可选本地文本向量化契约。
- [tool-knowledge-search](../tool-knowledge-search/README.zh.md) — 面向模型的 `knowledge_search` 工具。
- [storage-domain](../storage-domain/README.zh.md) — 本服务打开的持久领域。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 [tool-knowledge-search](../tool-knowledge-search/README.zh.md) 的 `knowledge_search` 工具把这些条目读进请求；通过 `autoRecall` 开启时的召回注入，在每轮前缀上最佳匹配；以及通过捕获段、整理段与重排调用自己带外的提供方调用。

#### KV Cache 影响

`knowledge_search` 工具拥有返回条目的请求前缀开销。召回注入追加在该轮已有消息之后，因此从不重写已缓存的历史；整理段、捕获段与重排调用的带外调用不携带会话上下文。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **语义排序需要挂载提供方** — 只有宿主挂载 `ctx.embedding` 时余弦排序才生效；没有它，打分器只匹配字面出现，可选的重排调用需要整理模型。Host 侧没有全文索引。
- **近似重复分组只是建议** — `findDuplicates` 只比较已保存的行，没有有效行的条目永不被提出，它报告的内容也不会自行合并。
- **捕获需要整理模型** — 缺少 provider 与 model 配对时不捕获任何内容；不再有原始转写回退。
- **模型整理需要显式配置** — 缺少 provider 与 model 配对时，条目保持写入时的分类。
- **标签是自由字符串** — 改名或拼写错误的标签会成为一个独立取值，无法合并。
- **取代关系只是提示** — 被标为 `superseded` 的条目只是被标记、不会被删除，因此两条都能展示给模型；只有页面的「不再有效」控件或 `removeEntry` 才会删除。
- **未注册目录以路径为键** — 工作目录不属于任何已注册 workspace 的条目各自形成一个以该路径为键的项目 scope，因此不同目录不会混在一起。之后注册该目录会让新捕获改用 id 为键的 scope，注册前写入的条目仍保留路径键，成为同一目录的第二个分组。
- **version-1 的 SQLite 单元不会升级** — 只有 JSON 后端能读取上一版的整单元形态，因此 SQLite 会响亮失败，而 JSON 会迁移。
- **没有文件导入或导出** — 对话是唯一的导入来源；条目无法从文件导入，也无法导出到文件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

`removeEntry` 的命名避开了命名空间服务成员 `remove`，客户端挂载会把同名方法视为冲突而拒绝。

</details>