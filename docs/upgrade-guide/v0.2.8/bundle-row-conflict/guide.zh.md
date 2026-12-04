---
kind: upgrade-guide
description: "安装或启用复用了其他已选 bundle 所插入 preset 行的 bundle，现在会以 `row-conflict` 被拒绝，而不再静默抢占该行。"
---

# 复用 preset 行会以 `row-conflict` 被拒绝

[English](guide.md) | 中文

## 变更

bundle 通过其 `package.json` 中 `dsh.bundle` 所列的 patch 文件声明 preset 行。Cordis Loader 每个行 id 只保留一个条目，因此两个已选 bundle 若以同一模块声明同一 id，就不可能同时拥有它：由后声明的 bundle 拿走该行。此前安装或启用这样的 bundle 会静默成功，被挤掉的 bundle 随后卸载失败并报 `bundle-in-use`，其模式也会出现在内置分组而不是自定义分组。

通过插件管理页面进行的安装与启用，现在会把每一个待插入的行与其他所有已选 bundle 比对，并拒绝复用：

- `installBundle` 会让 pnpm 完成拉取，随后拒绝该包，还原 `package.json` 与 `pnpm-lock.yaml`，该 bundle 既未被选中也未被安装。
- `setBundleEnabled(name, true)` 会在保存 profile 清单之前拒绝，选择结果保持原值。

`dsh plugin --profile <name> add <package>` 只是把参数转发给 pnpm，但在挑选 pnpm 装上的包时会做同样的比对，只是告警而不拒绝：冲突的 bundle 会保留安装、但不被选中，stderr 会点明被复用的行。只有插件管理页面会回答 `row-conflict`。

拒绝结果携带 `code: 'row-conflict'`，并在诊断信息里点明每一个被复用的行以及已经插入它的 bundle，例如 `bundle '@local/other-mode' already inserts row 'coding'`。插件管理页面会把本地化文案与该诊断一起展示。profile 自身的 `cordis.patch.yml` 所覆盖的行不参与比对，因为那一层是用户自己的编辑。

系统不会回溯改写任何状态：已经安装并选中的冲突 bundle 会保持原样，受影响的人只会在重新安装或重新启用时看到这一变化。

## 迁移

1. 读诊断信息，确定冲突的双方：你正在安装或启用的 bundle、被点名的行 id，以及已经插入该行的另一个已选 bundle。任何被复用的 id 都会被拒绝；最常见的是内置 id `standard`、`ptc`、`minimal`、`cordis`、`coding` 与 `computer`。
2. 让一个 bundle 拥有该行。若不需要另一个 bundle，在插件管理页面卸载它，或执行 `dsh plugin --profile <name> remove <package>`；随后再安装或启用你想要的那个。
3. 若两个 bundle 都要保留，改掉你可控的那一个的行名：修改该 bundle 的 `dsh.bundle` 列表所指 patch 文件中的条目 `id`，使其不再冲突，随后重新安装或启用该 bundle。
4. 确认安装或启用没有报错，`dsh plugin --profile <name> why <package>` 能解析到该包，且 Agent 预设页面把该模式列在自定义分组下、卸载入口可用。
