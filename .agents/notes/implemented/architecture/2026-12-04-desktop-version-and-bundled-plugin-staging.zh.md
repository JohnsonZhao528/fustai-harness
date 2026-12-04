# Agent Note: 解耦 Desktop 版本与内置 dsh，并按内容重新暂存插件

Status: implemented

[English](2026-12-04-desktop-version-and-bundled-plugin-staging.md) | 中文

## Problem

每次 Desktop 打包都需要一个未被任何已发布安装包使用过的版本串：更新源把一个版本视为「可用」或「已消耗」，已发布的对象绝不替换。而打包门还额外要求 Desktop 清单版本等于根目录 `@deepseek-ai/dsh` 版本，于是重新构建内置插件后再出一版安装包，就必须去改内容与本次无关的 dsh 和 Desktop Host 清单。

随包发布的移动网关插件还需要第二套机制。Host 用 Node 的模块查找从 profile 目录解析 bundle 条目，因此只存在于 `app.asar` 内的包永远挂不上。此前的 profile 准备把该插件复制进 profile 的 `node_modules`，并且只在复制出的 `package.json` 报告了不同的 `version` 时才刷新副本。只重建插件代码而不改它内部的 `version`，所有既有 profile 会继续运行旧字节；而 pnpm 会剪掉 profile 清单未声明的 `node_modules` 条目，所以这份副本还可能在一次与本插件无关的插件安装中消失。

## Decision

[发布元数据](../../../../apps/desktop/src/release.ts) 携带两个互相独立的版本：`version` 标识 Electron 壳、安装包和更新源条目，`dshVersion` 标识内置 dsh 运行时，插件兼容性与核心包集合都按它校验。[发布准备](../../../../apps/desktop/scripts/prepare-dsh.ts) 从 `apps/desktop/package.json` 读取 `version`，从根清单读取 `dshVersion`，不再要求两者相等。运行时描述文件同时记录二者。`verifyDesktopRuntime` 用正在验证的 Desktop 版本校验描述文件的 `version`，并用 `dshVersion` 校验共享的 `@deepseek-ai/dsh` 与 Desktop Host 条目。强制更新策略上报把 `dshVersion` 作为 `bundledDshVersion` 上报。一个 Desktop 发布仍然只携带一个内置 dsh 运行时，构建和启动都不会另选其他运行时。

[profile 准备](../../../../apps/desktop/src/project-manager.ts) 把每个随包插件暂存进 profile 的 `vendor/` 目录（pnpm 不会剪该目录），再链接进 `node_modules`，并为每个 profile 清单尚未声明的已暂存插件写入 `link:./vendor/<name>` 依赖。Windows 使用 junction，其他平台使用目录符号链接。

是否重新暂存按内容判定，而不是按插件内部的版本号。指纹是一段 SHA-256，覆盖描述文件为 `node_modules/<name>/` 下每个文件记录的 `path`、`sha256` 与可执行标志，并按插件名存入 `vendor/stage-record.json`。指纹不同、暂存清单缺失，或 `node_modules` 条目未解析到该暂存目录，都会重新暂存该插件。当描述文件的清单里没有该插件的任何行时，改用随包 `package.json` 的版本作为指纹；若该版本也读不出来，则直接比较暂存副本与随包副本的版本，并且不记录指纹。

加载器读 `dsh-plugin.json`，而暂存流程读 `package.json`。因此[发布校验](../../../../apps/desktop/src/runtime-tree.ts) 会拒绝清单文件缺失、无法解析、带 BOM 或两处版本不一致的内置插件。profile 准备在读取时容忍 UTF-8 BOM，因为 `readFileSync` 会把 BOM 保留为 U+FEFF 而 `JSON.parse` 会拒绝它：一个未经校验的 BOM 会让 Desktop 无法启动，而不是让引入它的发布构建失败。

[打包决策](2026-08-25-electron-desktop-packaging-and-updates.zh.md) 仍然拥有发布身份、签名、进程归属与更新流程；其中要求 Desktop 与 dsh 版本相等的那一条由本文取代。[内置运行时决策](2026-09-08-desktop-bundled-runtime-and-external-plugins.zh.md) 仍然拥有核心资源存储与外部插件依赖；从 npm 安装的插件继续走各自的版本驱动安装，绝不进入本文的暂存流程。

## Alternatives considered

- **每次重建插件都递增其版本号。** 只保留一处比较，但版本号退化成构建计数器，每次发布都要改一个内置包，而忘记递增会让所有 profile 悄无声息地停留在旧内容上。
- **启动时哈希已暂存的文件。** 每次启动都读完全部暂存文件，I/O 开销与插件体积成正比，并且重复了发布构建已经记录过的工作。描述文件清单本就持有逐文件摘要，因此指纹只需摘要这些已记录的值。
- **直接把插件复制进 `node_modules`。** pnpm 会删除清单未声明的条目，于是一次无关的插件安装就能删掉随包插件，留下一个已被选中但包不可读的 bundle。
- **在 profile 准备期间执行一次安装。** 首次启动就拉起包管理器并做网络解析，与[内置运行时决策](2026-09-08-desktop-bundled-runtime-and-external-plugins.zh.md) 记录的离线启动要求相矛盾，而且并非每条路径此刻都已具备可用的内置 pnpm。
- **保持 Desktop 与 dsh 版本相等。** 这是原先已发布的规则。它用一个编号锁定一套组合，代价是每次重出安装包都要改与本无关的清单，并把构建序列当成了兼容性承诺。单独记录 `dshVersion` 后，兼容性声明保持明确，构建序列则自由。

## Consequences

安装包可以被反复重新制作而不触碰 dsh 或 Desktop Host 清单，重新发布一个内置插件也能在一次发布内刷新所有 profile。版本号不再表示随包插件代码有变化，这个信号改由描述文件清单和暂存记录承载。

由更早发布创建的 profile 没有暂存记录，因此其首次启动会重新暂存每个随包插件并新增一条 `link:` 依赖；这次写入局限于暂存目录，重复执行也无害。由于指纹摘要的是内容，两个插件字节完全相同但版本号不同的发布会跳过重新暂存。

内置插件代码现在无需任何版本号改动即可送达用户，因此这部分代码的验证责任落在插件自身的测试与打包后的运行时冒烟上，而不是落在版本号递增上。
