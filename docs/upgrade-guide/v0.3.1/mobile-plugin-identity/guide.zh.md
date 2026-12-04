---
kind: upgrade-guide
description: "移动端插件更名，侧栏账号入口移除；主机注册改为跟随桌面端账号登录自动完成。"
---

# FustAI Harness 移动端取代侧栏 Remote 入口

[English](guide.md) | 中文

## 变更

桌面端内置的远程插件显示名从「FustAI 手机连接」改为 **FustAI Harness 移动端**（英文 FustAI Harness Mobile），侧栏不再出现它的账号卡片。桌面端登录后，插件自动向 FustAI 账号中心授权，并在 `relay.fustai.com` 注册本机为 Host；手机侧登录同一账号即可看到并连接本机。

## 迁移

1. 在插件管理页面（实验性插件分组）打开或关闭该插件，侧栏没有入口，也无需配对操作。
2. 通过账号中心完成桌面端登录，保持桌面端运行，在手机客户端确认本机出现在在线主机列表。
