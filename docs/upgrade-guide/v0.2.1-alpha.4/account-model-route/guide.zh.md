---
kind: upgrade-guide
description: "桌面端 profile 不再写入预设提供者，登录后由账号推理端点重写 llm-pi-ai 路由清单。"
---

# 模型路由由账号端点提供

[English](guide.md) | 中文

## 变更

新建桌面端安装的 profile，以及执行全部停用插件重置后重建的 profile，其 `llm-pi-ai` 提供者清单为空；版本更新不再追加七个厂商预设。`deepseek-account` 配置了 `modelRoute` 后，每次登录成功、共享密钥对齐或本地上传密钥，都会把账号推理端点返回的模型清单写入该清单的 `account` 路由，或刷新已在服务同一端点的路由。仅当原有选择指向账号已不再提供的提供者或模型时，`agent-default-model` 才切换到清单中的第一个模型，仍然挂载的选择保持不变。已有 profile 保留自己的提供者条目，登录只在旁边新增或刷新账号路由，因此登录完成后 Models 页面立即显示账号模型。

## 迁移

1. `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中自行添加的提供者条目无需改动；已有 profile 不需要编辑。
2. 登录，或在已登录状态下重启，打开 Models 页面。`account` 路由列出端点模型；若此前没有选择其它仍挂载的提供者，默认模型使用其中一个模型。
3. 若要让模型路由完全由用户维护，将 `deepseek-account` 条目的 `modelRoute` 设为 `null`，并手工配置 `llm-pi-ai` 提供者。