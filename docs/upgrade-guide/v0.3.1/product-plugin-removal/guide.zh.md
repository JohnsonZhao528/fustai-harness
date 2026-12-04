---
kind: upgrade-guide
description: "内置产品插件不再允许从插件管理页面卸载，只能通过开关停用。"
---

# 产品内置插件只可停用、不可卸载

[English](guide.md) | 中文

## 变更

插件管理页面对随产品发布的内置插件（目前为 `ds-harness-remote`）返回 `removable: false`：卡片归入内置插件配置分组并带 Beta 徽标，卸载入口消失，启用/停用开关保持可用。命令行不受此约束：`dsh plugin` 只是把参数转发给 pnpm，命令行的 `remove` 仍会移除该 bundle。

## 迁移

1. 原先需要卸载插件的流程改为使用停用开关；bundle 仍保留在 profile 清单中，随时可一键重新启用。
2. 确认卡片上不再出现卸载操作，且停用后宿主重启时该插件不再加载。
