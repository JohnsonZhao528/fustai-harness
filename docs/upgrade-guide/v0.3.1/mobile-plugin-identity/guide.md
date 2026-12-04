---
kind: upgrade-guide
description: "The mobile plugin shows a new name and its sidebar account entry is gone; host registration now follows the desktop account sign-in."
---

# FustAI Harness 移动端 replaces the Remote sidebar entry

English | [中文](guide.zh.md)

## Change

The Desktop-bundled remote plugin displays as **FustAI Harness 移动端** (English: FustAI Harness Mobile) instead of "FustAI 手机连接", and its account card no longer appears in the activity-bar sidebar. On a signed-in Desktop, the plugin authorizes against the FustAI account center on its own and registers this machine as a Host on `relay.fustai.com`; mobile clients connect once the same account is signed in on both sides.

## Migration

1. Open the plugin in the plugin manager page (experimental section) instead of the sidebar; use its enable/disable switch there. No configuration or pairing step exists in the plugin UI.
2. Sign in on the Desktop through the account center, keep the Desktop running, and confirm the mobile client lists this machine as an online host.
