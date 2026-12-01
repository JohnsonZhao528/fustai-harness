/**
 * Skills that ship inside the market so the page offers ready-to-install rows
 * without adding an index. Their files live here and install offline through
 * `installBundledSkill`.
 * @module @deepseek-ai/dsh-skill-market/src/builtin
 */

import { createHash } from 'node:crypto'
import type { CatalogSkill } from './catalog.ts'
import { BUILTIN_SKILL_ROWS, skillMarkdown } from './builtin-skills.ts'
import type { BundledSkillFile } from './installer.ts'
import type { SkillMarketCategory } from './types.ts'

/** Marker recorded as the source of a built-in row. */
export const BUILTIN_SKILL_SOURCE = 'builtin:skill-market'

/** Marker used as the package URL of a built-in row. */
const BUILTIN_PACKAGE_URL = 'builtin:skill-market'

/**
 * @param files - Bundled files.
 * @returns Lowercase SHA-256 over every path and content.
 */
function digestOf(files: readonly BundledSkillFile[]): string {
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.path)
    hash.update('\u0000')
    hash.update(file.content)
    hash.update('\u0000')
  }
  return hash.digest('hex')
}

/**
 * @param input - Row metadata and the files to install.
 * @returns A catalog row backed by bundled files.
 */
function bundledSkill(input: {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly category: SkillMarketCategory
  readonly tags: readonly string[]
  readonly files: readonly BundledSkillFile[]
}): CatalogSkill {
  return {
    name: input.name,
    version: '1.0.0',
    title: input.title,
    description: input.description,
    category: input.category,
    tags: input.tags,
    author: 'FustAI',
    license: 'MIT',
    bytes: input.files.reduce((total, file) => total + Buffer.byteLength(file.content), 0),
    sha256: digestOf(input.files),
    packageUrl: BUILTIN_PACKAGE_URL,
    source: BUILTIN_SKILL_SOURCE,
    permissions: { network: false },
    bundled: input.files,
  }
}

/** Hand-written rows with a tailored `SKILL.md`. */
const CURATED_SKILLS: readonly CatalogSkill[] = [
  bundledSkill({
    name: 'code-review',
    title: '代码审查',
    description: '按严重程度审查改动：先找正确性问题，再看安全风险，最后给可维护性建议，并附文件与行号。',
    category: 'coding',
    tags: ['代码审查', '质量', '安全'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: code-review
description: Review a diff, commit, branch, or pull request for correctness, security, and maintainability, and report findings by severity.
---

# 代码审查

当用户要求审查 diff、提交、分支或合并请求时使用本技能。

## 步骤
1. 先读改动本身，再读它依赖的上下文；不要只凭文件名判断。
2. 按顺序检查：正确性 → 安全与数据风险 → 可维护性 → 测试覆盖。
3. 每条发现标注级别：\`blocking\`（必须改）、\`should-fix\`（应当改）、\`nit\`（可选）。
4. 每条发现给出文件、行号、问题原因和可操作的修改建议。
5. 没有问题时要明确说明，并列出你检查过的方面。

## 约束
- 不评论纯风格偏好，除非它影响可读性或团队约定。
- 不把猜测写成结论；不确定时说明假设。
`,
    }],
  }),
  bundledSkill({
    name: 'meeting-notes',
    title: '会议纪要',
    description: '把会议记录整理成结论、待办、负责人和时间点，去掉寒暄与重复内容。',
    category: 'office',
    tags: ['会议', '纪要', '待办'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: meeting-notes
description: Turn raw meeting notes or transcripts into decisions, action items, owners, and deadlines.
---

# 会议纪要

当用户提供会议记录、录音转写或聊天记录时使用本技能。

## 输出结构
1. **会议信息**：主题、时间、参会人（缺失就写未提供）。
2. **结论**：已经拍板的事项，逐条列出。
3. **待办**：每项包含任务、负责人、截止时间；缺失的字段写“待确认”。
4. **待决问题**：尚未达成一致的点，写清分歧双方。
5. **下次同步**：时间或触发条件，没有就省略。

## 约束
- 只写记录中出现的结论，不替参会人做决定。
- 合并重复表述，删掉寒暄和跑题内容。
- 保留专有名词和数字的原文。
`,
    }],
  }),
  bundledSkill({
    name: 'prompt-polish',
    title: '提示词润色',
    description: '把口语化需求改写成结构清晰、约束明确的提示词，并说明改动理由。',
    category: 'writing',
    tags: ['提示词', '写作', 'AI'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: prompt-polish
description: Rewrite a rough request into a structured prompt with role, task, constraints, and output format, then explain the changes.
---

# 提示词润色

当用户想改写、优化或诊断一条提示词时使用本技能。

## 步骤
1. 复述用户真正想要的结果，指出原文里含糊的地方。
2. 按需补齐四块：角色与背景、任务、约束、输出格式。
3. 删掉互相冲突或无法验证的要求。
4. 给出改写后的提示词，再附 2–4 条改动说明。
5. 如果原文已经足够清楚，直接说明并只做小幅调整。

## 约束
- 不堆砌形容词和口号，约束要可检查。
- 不改变用户的核心意图；有歧义时先列选项再改写。
`,
    }],
  }),
  bundledSkill({
    name: 'data-insights',
    title: '数据洞察',
    description: '从表格或指标里找出异常、趋势和可执行结论，先给结论再给依据。',
    category: 'data',
    tags: ['数据', '分析', '指标'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: data-insights
description: Analyze a table or metric set for anomalies, trends, and actionable conclusions, leading with findings and showing the evidence behind each.
---

# 数据洞察

当用户给出表格、导出数据或一组指标时使用本技能。

## 输出结构
1. **三条结论**：最重要、最可执行的发现，按影响排序。
2. **依据**：每条结论对应的数字、对比基线和时间范围。
3. **异常**：偏离趋势的点，说明是否可能是口径或采集问题。
4. **建议动作**：下一步可以验证或改变的 1–3 件事。

## 约束
- 先确认口径：时间范围、单位、缺失值和重复行。
- 区分相关与因果，不夸大样本结论。
- 数据不足以支撑结论时直接说明缺什么。
`,
    }],
  }),
  bundledSkill({
    name: 'release-notes',
    title: '发布说明',
    description: '把提交记录或改动清单整理成面向用户的发布说明，区分新功能、改进与修复。',
    category: 'writing',
    tags: ['发布', '变更记录', '文档'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: release-notes
description: Turn commits or a change list into user-facing release notes grouped into features, improvements, and fixes.
---

# 发布说明

当用户要写版本发布说明、更新日志或升级提示时使用本技能。

## 输出结构
1. **版本与日期**：缺失时写“待确认”。
2. **新功能**：用户能感知的新能力，写清使用场景。
3. **改进**：行为、性能或体验上的变化。
4. **修复**：修复的问题和影响范围。
5. **升级注意**：破坏性变更、迁移步骤、需要手动处理的事项。

## 约束
- 面向用户描述结果，不照抄提交信息里的内部实现细节。
- 合并同类条目，每条一行，动词开头。
- 破坏性变更必须单独成段，不能藏在修复列表里。
`,
    }],
  }),
  bundledSkill({
    name: 'computer-use',
    title: '电脑控制',
    description: '用 computer_* 工具或 shell 操控真实桌面：观察窗口与控件，批量执行鼠标键盘动作，同一次调用里核对结果。',
    category: 'office',
    tags: ['电脑控制', '自动化', '桌面'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: computer-use
description: Drive the real Windows desktop with the computer_* tools — observe windows and UI trees, batch mouse and keyboard actions, and verify in the same call; fall back to shell automation when the tools are absent.
---

# 电脑控制

当用户要求操作本机应用或桌面（打开软件、填写窗口、跨应用搬运数据）时使用本技能。

## 前置判断
1. 会话里有 computer_* 工具时优先使用：computer_windows 列窗口，computer_ui 读控件（原生 Win32/WPF/UWP），computer_screenshot 看自绘界面（微信、Electron、浏览器内容），computer_input 批量执行，computer_launch 启动应用。
2. 没有 computer_* 工具时退回 shell：启动用 Start-Process，进程用 Get-Process/Stop-Process，文件交给文件工具；窗口内交互无法可靠完成时直接告知用户，不要盲目点击。

## 操作步骤
1. 先观察一次：computer_windows 拿窗口 hwnd，再读目标（原生窗口用 computer_ui，自绘界面用 computer_screenshot）；小范围读取加 filter:'interactive' 或 maxNodes。
2. 规划好整个序列后在一次 computer_input 里批量下发（steps: click/type/key/scroll/drag），用 observe:'screenshot' 或 'both' 在同一次调用里核对结果。
3. 点击优先级：控件 ref → 键盘快捷键 → 窗口相对坐标（xPct/yPct）→ 绝对像素。
4. 窗口标题可能重名，歧义时带 hwnd；type 直接发 Unicode，中文不用剪贴板；批量在首个失败步骤停止并报告 failedStep。
5. 界面变化后旧 ref 可能失效：需要 ref 时重新 computer_ui，否则用返回的截图核对。

## 约束
- 发消息、删文件、改系统设置、花钱、丢弃未保存工作等不可逆或第三方副作用，先征得用户同意。
- 不关闭、最小化或挪动与任务无关的窗口；结束时不留半开的对话框。
- 同一步骤连续失败两次就停下重新观察，不重复硬试。
- 汇报写清用了哪个窗口、做了什么、验证看到了什么。
`,
    }],
  }),
  bundledSkill({
    name: 'browser-use',
    title: '浏览器控制',
    description: '用浏览器 MCP 工具或 computer_* 工具驱动网页：打开页面、填表单、核对内容；只需要内容时改用网页抓取。',
    category: 'office',
    tags: ['浏览器', '自动化', '网页'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: browser-use
description: Control a web browser to open pages, fill forms, and verify results — prefer mounted browser MCP tools, fall back to computer_* keyboard driving, and use web fetch/search when only page content is needed.
---

# 浏览器控制

当用户要求打开网页、在网页里查找/填写/提交、核对页面内容时使用本技能。

## 工具选择
1. 会话挂了浏览器 MCP 工具（mcp__chrome-devtools__*、mcp__browser-mcp__browser 等）时优先用：直接寻址页面元素，能读控制台和网络，最可靠。
2. 没有浏览器工具但有 computer_* 工具时：computer_launch 打开 URL，ctrl+l 聚焦地址栏输入网址，之后用键盘和窗口相对坐标操作；读页面用 computer_screenshot。
3. 只需要页面内容、不需要交互时，用 web 抓取/搜索代替驱动浏览器，更快更省。

## 操作步骤
1. 打开页面后先观察（快照或截图）再动手；每次导航都会改变页面状态，跳转后重新观察。
2. 填表单批量进行：点第一个输入框，逐字段输入并用 tab 切换，提交单独成一步，提交前先核对。
3. 优先用页面自带的搜索框、地址栏和菜单，不在长列表里逐像素找。
4. 每个关键动作后核对结果（快照、截图或控制台输出）再继续。

## 约束
- 登录、验证码、支付、向真人发送消息等动作交给用户完成或先征得同意。
- 不绕过网站的反自动化措施；被拦截时告知用户。
- 同一做法连续失败两次就换方法：换选择器、换入口或改用抓取。
`,
    }],
  }),
  bundledSkill({
    name: 'video-production',
    title: '视频制作',
    description: '从脚本分镜到成片：先对齐平台与时长，再产出文案与分镜，用 shell 驱动 ffmpeg 剪辑合成，导出前核对规格。',
    category: 'design',
    tags: ['视频', '剪辑', '分镜'],
    files: [{
      path: 'SKILL.md',
      content: `---
name: video-production
description: Produce a short video end to end — agree on platform and duration, write the script and storyboard, cut and assemble with ffmpeg through the shell, and verify the export specs before delivery.
---

# 视频制作

当用户要求制作视频（口播、产品介绍、教程、剪辑已有素材）时使用本技能。

## 步骤
1. 先对齐三件事：发布平台与画幅（竖屏 1080x1920 / 横屏 1920x1080）、目标时长、素材现状（用户提供 / 需要拍摄或生成 / 纯图文）。缺一项就先问，不要自己默认。
2. 产出脚本：口播文案 + 分镜表（每镜：画面内容、时长、字幕要点），按平台节奏控制信息密度。
3. 盘点素材：列出每个分镜对应的素材文件或获取方式；缺素材时给出明确的拍摄/生成清单，不替用户编造。
4. 剪辑合成用 shell 驱动 ffmpeg：先 ffprobe 确认素材规格，再剪辑拼接、加字幕（subtitles 滤镜配 srt/ass）、合并音轨；每步输出到临时文件，失败可回退。
5. 导出前核对：时长、分辨率、帧率、音轨与封面；用 ffprobe 复核后交付，并附 ffmpeg 命令清单便于复现。

## 约束
- 只使用用户有版权或明确授权的素材；不下载来源不明的音视频。
- 生成式视频/图像能力取决于会话挂载的工具，没有就说清，不承诺做不到的生成。
- ffmpeg 命令先在短片段或低分辨率上试跑，再跑全量，避免长时间无效渲染。
- 大文件渲染用 jobs 后台执行，避免阻塞会话。
`,
    }],
  }),
]

/**
 * @param row - One generated row.
 * @returns A catalog row whose only file is a templated `SKILL.md`.
 */
function generatedSkill(row: (typeof BUILTIN_SKILL_ROWS)[number]): CatalogSkill {
  const [name, title, description, category, tags] = row
  return bundledSkill({
    name,
    title,
    description,
    category,
    tags: tags.split(','),
    files: [{ path: 'SKILL.md', content: skillMarkdown(row) }],
  })
}

/** Built-in catalog rows, shown before rows from configured indexes. */
export const BUILTIN_SKILLS: readonly CatalogSkill[] = [
  ...CURATED_SKILLS,
  ...BUILTIN_SKILL_ROWS.map(generatedSkill),
]
