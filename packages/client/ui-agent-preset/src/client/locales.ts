/** Locale bundles for the agent-preset hero chip, header label, and management section. */

import { guideEn, guideZh, type PresetGuideKey } from './guide-locales.ts'

/** Locale keys these surfaces render. */
export type AgentPresetSettingsKey =
  | PresetGuideKey
  | 'builtInGroup'
  | 'customGroup'
  | 'seatHint'
  | 'headerHint'
  | 'nav'
  | 'sectionIntro'
  | 'setDefault'
  | 'view'
  | 'remove'
  | 'removeConfirmTitle'
  | 'removeConfirmDescription'
  | 'removeConfirm'
  | 'cancel'
  | 'removeUnavailable'
  | 'removeFailed'
  | 'removeOverridden'
  | 'removeRestartRequired'
  | 'presetStandardName'
  | 'presetStandardDescription'
  | 'presetPtcName'
  | 'presetPtcDescription'
  | 'presetMinimalName'
  | 'presetMinimalDescription'
  | 'presetCordisName'
  | 'presetCordisDescription'
  | 'presetCodingName'
  | 'presetCodingDescription'
  | 'presetComputerName'
  | 'presetComputerDescription'
  | 'inUse'
  | 'noDescription'
  | 'brokenBadge'
  | 'switchRefused'
  | 'standardUnavailable'
  | 'close'
  | 'creatorDraft'
  | 'createPlugin'
  | 'createPluginDescription'
  | 'createPluginChecking'
  | 'createPluginUnavailable'
  | 'createPluginMissing'

/** English copy. */
export const en: Record<AgentPresetSettingsKey, string> = {
  ...guideEn,
  builtInGroup: 'Built-in', customGroup: 'Custom',
  sectionIntro: 'Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to FustAI.',

  seatHint: 'Choose the agent preset for your new task',
  headerHint: 'The agent preset chosen when this task started',
  nav: 'Agent presets',

  setDefault: 'Set as new task default',
  view: 'View configuration',

  remove: 'Delete mode',
  removeConfirmTitle: 'Delete “{name}”?',
  removeConfirmDescription:
    'This mode comes from an installed bundle. Deleting it removes the mode and anything else that bundle provides.',
  removeConfirm: 'Delete',
  cancel: 'Cancel',
  removeUnavailable: 'This mode cannot be deleted.',
  removeFailed: 'Could not delete the mode.',
  removeOverridden: 'Another configuration still provides this mode, so it was kept.',
  removeRestartRequired: 'Mode deleted. Restart FustAI to finish.',

  presetStandardName: 'Standard mode',
  presetStandardDescription:
    'Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed.',
  presetPtcName: 'PTC mode',
  presetPtcDescription:
    'Includes all Standard mode capabilities. Better suited to tasks that call tools in batches and then filter, organize, deduplicate, count, or summarize the results.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',
  presetCordisName: 'Creator mode',
  presetCordisDescription:
    'Customize FustAI through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.',
  presetCodingName: 'Coding mode',
  presetCodingDescription:
    'Focused software development: investigate before changing, keep diffs minimal, implement completely, and verify by running. Includes file, search, shell, subagent, planning, and delivery tools.',
  presetComputerName: 'Computer control',
  presetComputerDescription:
    'Opens local apps and web pages, observes the screen through screenshots and UI Automation, then acts with mouse and keyboard (for example, sending a WeChat message). Windows only.',

  inUse: 'New task default',

  noDescription: 'No description.',
  brokenBadge: 'Failed to load',

  switchRefused: 'Could not switch to {name}: {reason}',
  standardUnavailable: 'Standard mode is unavailable. Restore it or choose another available mode.',

  close: 'Close',

  creatorDraft: 'Let the agent help me create a preset',
  createPlugin: 'Let the agent create a plugin',
  createPluginDescription: 'Enter Creator mode and make your own FustAI plugin',
  createPluginChecking: 'Checking whether Creator mode is available',
  createPluginUnavailable: 'Temporarily unavailable. Reopen this menu to retry',
  createPluginMissing: 'Creator mode is not included in this configuration',

}

/** Simplified Chinese copy. */
export const zh: Record<AgentPresetSettingsKey, string> = {
  ...guideZh,
  builtInGroup: '内置', customGroup: '自定义',
  sectionIntro: '选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 FustAI 的能力用「创造模式」。',

  seatHint: '选择新任务使用的 Agent 预设',
  headerHint: '本任务的 Agent 预设，在任务开始时确定',
  nav: 'Agent 预设',

  setDefault: '设为新任务默认',
  view: '查看配置',

  remove: '删除模式',
  removeConfirmTitle: '删除「{name}」？',
  removeConfirmDescription: '该模式来自已安装的扩展包。删除后会同时移除这个模式，以及该扩展包提供的其他内容。',
  removeConfirm: '删除',
  cancel: '取消',
  removeUnavailable: '该模式无法删除。',
  removeFailed: '删除模式失败。',
  removeOverridden: '其他配置仍提供该模式，因此未删除。',
  removeRestartRequired: '模式已删除，重启 FustAI 后生效。',

  presetStandardName: '标准模式',
  presetStandardDescription: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  presetPtcName: 'PTC 模式',
  presetPtcDescription: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  presetMinimalName: '极简模式',
  presetMinimalDescription: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  presetCordisName: '创造模式',
  presetCordisDescription: '用对话定制 FustAI：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
  presetCodingName: '编程模式',
  presetCodingDescription: '专注代码开发：先调研后修改、最小 diff、完整实现并运行验证，配齐文件、搜索、终端、子代理与规划工具。',
  presetComputerName: '电脑操作模式',
  presetComputerDescription: '打开本机应用或网页，用截图与 UI Automation 观察屏幕，再点击、输入、按键完成任务（例如打开微信给联系人发一条消息）。仅支持 Windows。',

  inUse: '新任务默认',

  noDescription: '暂无描述。',
  brokenBadge: '加载失败',

  switchRefused: '无法切换到「{name}」：{reason}',
  standardUnavailable: '标准模式不可用，请恢复该模式或选择其他可用模式。',

  close: '关闭',

  creatorDraft: '让 Agent 帮我创建预设模式',
  createPlugin: '让 Agent 创建插件',
  createPluginDescription: '进入创造模式，制作属于你的 FustAI 插件',
  createPluginChecking: '正在确认创造模式是否可用',
  createPluginUnavailable: '暂时不可用，请重新打开菜单重试',
  createPluginMissing: '当前配置未提供创造模式',

}

// The resolution itself is the shared fold in `dsh-agent-preset-registry/display`,
// re-exported here so every surface in this plugin reads one path; the
// Settings plugin list inlines the same fold over this plugin's dictionaries.
export { isBuiltInPreset, presetDisplayText } from '@deepseek-ai/dsh-agent-preset-registry/display'
export type { PresetDisplaySource, PresetDisplayText } from '@deepseek-ai/dsh-agent-preset-registry/display'
