---
description: "知识库页面：通过 remote.knowledgeBase 按 scope 与分类筛选、搜索、整理、新建、编辑、确认与删除本地知识条目。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-knowledge-base

[English](README.md) | 中文

## 概述

本包在侧边栏新增「知识库」入口及其页面。页面按最新优先列出条目，显示正文预览、scope、分类、标签与最近更新时间，并在列表上方的内联表单中编辑。每次读取与写入都通过 `ctx.remote.knowledgeBase` 交给 Host 的 [`knowledgeBase`](../../storage/knowledge-base/README.zh.md) 服务。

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

入口注册在 `sidebar.panellist`，order 为 10，因此排在插件入口之后的第一位。选中后在 `knowledge` 面板键下挂载该页面。

页面包含：

- 匹配标题、正文与标签的搜索框、覆盖 Host 所报分类的分类筛选片、scope 筛选片——**全部范围**、**用户级**，以及条目中出现的每个项目 scope 各一片（已注册 workspace 显示其标题，其他目录显示路径最后一段；超出时横向滚动）——以及**新建条目**按钮。
- 标题旁的**整理**按钮，以及 Host 也会自动整理条目的提示；点击后先导入最近的对话，再回报扫描、导入、重分类、分类补全、标签规范化与重复合并的数量，以及多少条模型摘要降级为原始转写。被这一段跳过的对话会连同其已存标题与原因列在回报下方，每条带一个**立即捕获**按钮，按需只对该对话重新判定。
- 内联编辑器，含 scope 选择——**用户级**或条目中出现的任一项目 scope，已注册 workspace 始终可选——分类选择、标题、正文与逗号分隔的标签输入；新条目默认用户级 scope，**保存**提交，**取消**丢弃草稿，Host 拒绝写入时编辑器保持打开。
- 每个条目一张卡片：标题、截断到 260 个字符的正文预览、标明所属项目或**用户级**的 scope 徽标、分类徽标、标签片、本地化更新时间、条目携带的归属理由、项目级条目无法识别具体仓库时的提示，以及**编辑**、**仍然正确**与**不再有效**。

错误状态会显示**重试**并重新读取列表。变更会在列表上方公布结果，成功时重新加载列表。被跳过对话上的**立即捕获**会对该单个会话以 `force` 调用 `capture`，成功时重新加载，因此一段跳过的对话——包括被早前一段误判抑制的——无需等其内容变化即可挽回。**仍然正确**调用 `verify` 刷新该条目的验证时间，**不再有效**则删除该条目，因此一条过期的捕获记忆可以一键确认或丢弃。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`client/index.ts` 注册 `knowledge.base` 字典，并以 `knowledge` 键把页面注入 `main`，同时把侧边栏图标注册进 `sidebar.panellist`。`knowledge-store.ts` 持有 `HostObservable<KnowledgeView>`：第一个订阅者触发读取，最后一个订阅者离开时重置状态，因此重新打开的页面不会显示旧列表。组件把搜索文本、scope 筛选、分类筛选与草稿保留为本地状态；草稿要么创建新条目，要么携带被编辑的 id。scope 筛选片、编辑器的 scope 选择器与卡片徽标都从标准的 `useWorkspaces` 快照解析已注册 workspace 的标题；没有任何 workspace 注册的项目 scope 以条目记录的目录最后一段命名，没有记录目录时回退显示原始 id。保存时按逗号拆分标签字段、逐个去除空白并丢弃空值，再把所选 scope 一并交给 Remote；由 Host 施加自身限制、规范化与 scope 缺省。分类筛选片与编辑器选择器渲染 Host 在快照中返回的分类——每个持有条目的分类一片，顺序沿用 Host——未改名的种子分类经 `category.<id>` 词典键取文案，否则显示已存名字；种子 id 与默认分类取自 Host 的 `@deepseek-ai/dsh-knowledge-base/categories` 常量。筛选留在本地，整理会调用 Remote 后重新读取列表。Host 转发 `knowledge-base/changed` 事件时，store 也会重新读取自身，因此在页面打开期间落地的捕获无需手动刷新即可出现。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [knowledge-base](../../storage/knowledge-base/README.zh.md) — 本页面调用的 Host 服务。
- [ui-skill-market](../ui-skill-market/README.zh.md) — 采用相同状态模式的兄弟页面。
- [client-ui-slots](../ui-slots/README.zh.md) — 此处使用的插槽与 observable 注册。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本页面只在浏览器中渲染 Host 数据，不向模型请求添加任何内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **不再有效没有确认** — 按钮会立即移除条目，页面也不提供撤销。
- **搜索只覆盖已加载条目** — 筛选在浏览器内针对当前列表进行，没有服务端搜索或分页。
- **分类在页面上只读** — Host 已提供 `mergeCategory` 与 `renameCategory`，但尚无控件调用，因此整理模型自行新建的分类会一直保留自己的筛选片，直到被合并。
- **没有标签选择器** — 标签以逗号分隔手写，拼写差异会成为不同的取值，已有标签无法一键复用。
- **scope 筛选片跟随条目** — 项目 scope 只在仍有条目携带它时才有筛选片，因此没有条目的已注册 workspace 不会有筛选片。没有 workspace 注册的 scope 以条目记录的目录最后一段命名，没有记录目录时显示原始 workspace id。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

页面内的 `KnowledgeBaseRemote` 接口对应生成的 Remote 描述符；请与 Host 装饰器的方法名保持一致。

</details>