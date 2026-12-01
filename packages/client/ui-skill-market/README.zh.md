---
description: "技能市场页面：浏览索引、通过 remote.skillMarket 安装、更新、启用、禁用与移除技能。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-skill-market

[English](README.md) | 中文

## 概述

本包在侧边栏新增「技能市场」入口及其页面。页面列出已配置的索引源，允许新增与移除页面添加的来源，并按目录为每个技能显示一行及其安装状态与可用操作。每次读取与变更都通过 `ctx.remote.skillMarket` 交给 Host 的 [`skillMarket`](../../skill/skill-market/README.zh.md) 服务。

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

入口注册在 `sidebar.panellist`，order 为 20，因此排在插件入口之后。选中后在 `skills` 面板键下挂载该页面。

页面分三个区域：

- **索引源** — 每个已配置索引及其最近一次抓取错误、移除按钮，以及新增绝对 URL 的表单。Host 拒绝时表单保留草稿。
- **筛选** — 匹配名称、标题、描述与标签的搜索框，以及目录实际包含的分类筛选片，**全部**在前。
- **目录标签页** — **可安装**（默认选中）与**已安装**，各自只列出对应视图的行，按标题排序。可安装行提供**安装**；已安装行显示版本、更新标记，以及**启用**或**禁用**、**移除**。每个标签页保留各自的空态提示。

`刷新` 重新读取所有索引并忽略 Host 缓存；错误状态提供走缓存的「重试」。变更会在列表上方公布结果，成功时重新加载目录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`client/index.ts` 注册 `skills.market` 字典，并以 `skills` 键把页面注入 `main`，同时把侧边栏图标注册进 `sidebar.panellist`。`market-store.ts` 持有一个 `HostObservable<MarketView>`：第一个订阅者触发读取，最后一个订阅者离开时重置状态，因此重新打开的页面不会显示旧快照。变更会把行名加入 `pending`，索引编辑则置起 `busyIndex`，随后走缓存路径重新读取。组件把搜索文本、选中分类与索引草稿保留为本地状态，并用 `useMemo` 从快照派生行。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [skill-market](../../skill/skill-market/README.zh.md) — 本页面调用的 Host 服务。
- [ui-plugin-market](../ui-plugin-market/README.zh.md) — 本页面沿用其侧边栏排序与状态模式。
- [client-ui-slots](../ui-slots/README.zh.md) — 此处使用的插槽与 observable 注册。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本页面只在浏览器中渲染 Host 数据，不向模型请求添加任何内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **无法从页面移除配置源** — `cordis.yml` 中的索引源由 Host 拥有，移除按钮会报告该拒绝。
- **重名会隐藏来源** — 目录对每个技能名只保留一行，页面无法显示它来自哪个源。
- **进度只有两种状态** — 在该行下载、校验与目录换入全部完成之前，行一直显示为安装中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

页面内的 `SkillMarketRemote` 接口对应生成的 Remote 描述符；请与 Host 装饰器的方法名保持一致。

</details>