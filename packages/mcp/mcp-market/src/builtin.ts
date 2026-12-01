/**
 * Mainstream MCP servers shipped with the market so the page is useful without
 * adding an index first. Every row starts a published npm package through
 * `npx -y`, so no configuration is needed beyond what each upstream server
 * documents.
 * @module @deepseek-ai/dsh-mcp-market/src/builtin
 */

import type { CatalogServer } from './catalog.ts'
import type { McpMarketCategory } from './types.ts'

/** Marker stored as the source of a built-in row. */
export const BUILTIN_MCP_SOURCE = 'builtin:mcp-market'

/**
 * One built-in row: npm package, catalog id, title, description, category,
 * comma-separated tags, and publisher.
 */
type BuiltinRow = readonly [
  pkg: string,
  id: string,
  title: string,
  description: string,
  category: McpMarketCategory,
  tags: string,
  author: string,
]

/** Built-in rows, shown before rows from configured indexes. */
const ROWS: readonly BuiltinRow[] = [
  ['@modelcontextprotocol/server-filesystem', 'filesystem', '文件系统（Filesystem）', '官方参考实现：在允许的根目录内读取、写入、搜索和移动文件。', 'other', '官方,文件,本地', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-sequential-thinking', 'sequential-thinking', '循序思考（Sequential Thinking）', '官方参考实现：把复杂问题拆成可回溯的思考步骤，适合规划与推理任务。', 'other', '官方,推理,规划', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-everything', 'everything', '协议示例（Everything）', '官方示例服务器：集中演示工具、资源、提示词与采样能力，适合验证客户端联通性。', 'other', '官方,示例,调试', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-github', 'github-official', 'GitHub（官方参考实现）', '官方参考实现：查询仓库、议题与合并请求，读取文件并检索代码，需要 GitHub Token。', 'dev', '官方,代码托管,研发', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-slack', 'slack-official', 'Slack（官方参考实现）', '官方参考实现：列出频道、读取消息、发送消息并管理会话，需要 Slack Token。', 'office', '官方,团队沟通,消息', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-postgres', 'postgres', 'PostgreSQL 数据库', '官方参考实现：以只读方式查询 PostgreSQL，读取表结构并执行 SQL。', 'data', '官方,数据库,SQL', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-puppeteer', 'puppeteer', 'Puppeteer 浏览器', '官方参考实现：打开页面、点击、填表、截图并执行脚本。', 'browser', '官方,浏览器,自动化', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-brave-search', 'brave-search-official', 'Brave 搜索（官方参考实现）', '官方参考实现：调用 Brave Search API 做网页与本地搜索，需要 API Key。', 'search', '官方,搜索,网络', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-google-maps', 'google-maps', 'Google 地图', '官方参考实现：地点检索、地理编码、路线规划与周边查询，需要 API Key。', 'search', '官方,地图,位置', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-pdf', 'pdf', 'PDF 阅读', '官方参考实现：加载 PDF、按块分页抽取文本，并支持交互式查看。', 'office', '官方,文档,解析', 'Model Context Protocol'],
  ['@modelcontextprotocol/server-memory', 'memory', '记忆图谱（Memory）', '官方参考实现：用知识图谱保存跨会话事实，提供实体、关系和观察的读写工具。', 'other', '官方,记忆,知识图谱', 'Model Context Protocol'],
  ['@playwright/mcp', 'playwright', 'Playwright 浏览器', '微软官方浏览器自动化：导航、点击、填表、截图，并对页面做可访问性快照。', 'browser', '浏览器,自动化,测试', 'Microsoft'],
  ['chrome-devtools-mcp', 'chrome-devtools', 'Chrome DevTools', 'Chrome 官方开发工具：性能追踪、网络请求检查、控制台日志与页面快照。', 'browser', '浏览器,调试,性能', 'Google'],
  ['@browsermcp/mcp', 'browser-mcp', 'Browser MCP', '复用本机 Chrome 已登录的会话做页面操作，适合需要真实登录态的任务。', 'browser', '浏览器,自动化,登录态', 'Browser MCP'],
  ['figma-developer-mcp', 'figma', 'Figma 设计交付', '读取 Figma 文件的结构、样式与组件，按设计稿生成前端代码，需要 Access Token。', 'design', '设计,前端,协作', 'Framelink'],
  ['@sentry/mcp-server', 'sentry', 'Sentry 错误监控', '查询项目、议题与错误详情，辅助定位线上异常，需要 Sentry Token。', 'cloud', '监控,错误,运维', 'Sentry'],
  ['@notionhq/notion-mcp-server', 'notion', 'Notion 文档', '官方服务器：检索页面、读取与写入数据库条目，需要 Notion Integration Token。', 'office', '文档,知识库,协作', 'Notion'],
  ['@supabase/mcp-server-supabase', 'supabase', 'Supabase', '管理项目、执行 SQL、读取表结构与边缘函数日志，需要 Supabase Token。', 'data', '数据库,后端,云服务', 'Supabase'],
  ['firecrawl-mcp', 'firecrawl', 'Firecrawl 网页抓取', '抓取、解析和爬取网页，输出干净的 Markdown，需要 API Key。', 'search', '抓取,搜索,研究', 'Firecrawl'],
  ['exa-mcp-server', 'exa', 'Exa 语义搜索', '面向 AI 的语义网页搜索与内容抓取，支持多步研究，需要 API Key。', 'search', '搜索,研究,网络', 'Exa'],
  ['tavily-mcp', 'tavily', 'Tavily 搜索', '为智能体优化的网页搜索与内容提取，需要 API Key。', 'search', '搜索,研究,网络', 'Tavily'],
  ['@upstash/context7-mcp', 'context7', 'Context7 文档检索', '按需拉取主流库和框架的最新官方文档与代码示例，减少过时 API 的猜测。', 'dev', '文档,检索,开发', 'Upstash'],
  ['@cloudflare/mcp-server-cloudflare', 'cloudflare', 'Cloudflare', '管理 Workers、KV、R2、D1 与 DNS 等资源，需要 Cloudflare API Token。', 'cloud', '云服务,部署,边缘', 'Cloudflare'],
  ['@heroku/mcp-server', 'heroku', 'Heroku', '列出应用、查看日志、管理配置变量并执行部署操作，需要 Heroku Token。', 'cloud', '云服务,部署,运维', 'Heroku'],
  ['@netlify/mcp', 'netlify', 'Netlify', '管理站点、部署与表单，查看构建日志，需要 Netlify Token。', 'cloud', '云服务,部署,前端', 'Netlify'],
  ['@mongodb-js/mongodb-mcp-server', 'mongodb', 'MongoDB', '查询集合、检查索引与执行聚合，需要连接字符串。', 'data', '数据库,文档型,查询', 'MongoDB'],
  ['@neondatabase/mcp-server-neon', 'neon', 'Neon Postgres', '创建分支、执行 SQL 与管理项目，需要 Neon API Key。', 'data', '数据库,Postgres,云服务', 'Neon'],
  ['@pinecone-database/mcp', 'pinecone', 'Pinecone 向量库', '创建索引、写入与检索向量，适合检索增强场景，需要 API Key。', 'data', '向量库,检索,AI', 'Pinecone'],
  ['@elastic/mcp-server-elasticsearch', 'elasticsearch', 'Elasticsearch', '用自然语言查询索引、查看映射与聚合结果，需要集群地址。', 'data', '搜索,日志,数据', 'Elastic'],
  ['@postman/postman-mcp-server', 'postman', 'Postman', '读取集合与环境、发起接口请求并生成代码片段，需要 Postman API Key。', 'dev', '接口,测试,协作', 'Postman'],
  ['@paypal/mcp', 'paypal', 'PayPal', '查询交易、发票与订阅，辅助对账与支付排查，需要 PayPal 凭据。', 'business', '支付,财务,接口', 'PayPal'],
  ['@shopify/dev-mcp', 'shopify', 'Shopify 开发', '检索 Shopify API 文档、校验 GraphQL 与管理开发商店，需要商店凭据。', 'business', '电商,开发,接口', 'Shopify'],
  ['@salesforce/mcp', 'salesforce', 'Salesforce', '查询与更新对象记录、执行 SOQL，需要 Salesforce 连接配置。', 'business', 'CRM,企业,数据', 'Salesforce'],
  ['@auth0/auth0-mcp-server', 'auth0', 'Auth0', '管理应用、用户与规则，排查登录问题，需要租户凭据。', 'security', '身份,认证,安全', 'Auth0'],
  ['@e2b/mcp-server', 'e2b', 'E2B 沙箱', '在云端沙箱里运行代码并读写文件，适合隔离执行场景，需要 API Key。', 'cloud', '沙箱,执行,云服务', 'E2B'],
  ['github-mcp-server', 'github-repo', 'GitHub 仓库管理', '管理仓库、分支、提交与议题，覆盖常见的 Git 托管操作，需要 Token。', 'dev', '代码托管,研发,协作', 'Community'],
  ['google-workspace-mcp', 'google-workspace', 'Google Workspace', '操作 Docs、Sheets、Drive、Gmail 与日历，需要 OAuth 凭据。', 'office', '办公,文档,邮件', 'Community'],
  ['kubernetes-mcp-server', 'kubernetes', 'Kubernetes', '查看与操作集群资源，支持 OpenShift，读取上下文配置即可使用。', 'cloud', '容器,运维,集群', 'Community'],
  ['mcp-server-kubernetes', 'kubernetes-kubectl', 'Kubernetes（kubectl）', '通过 kubectl 读取资源、查看日志并执行常见运维命令。', 'cloud', '容器,运维,日志', 'Community'],
  ['argocd-mcp', 'argocd', 'Argo CD', '查看应用同步状态、触发同步与回滚，需要 Argo CD 地址与令牌。', 'cloud', '部署,GitOps,运维', 'Community'],
  ['docker-mcp', 'docker', 'Docker', '列出容器与镜像、查看日志并在容器内执行命令，需要本机 Docker。', 'cloud', '容器,运维,本地', 'Community'],
  ['@apify/actors-mcp-server', 'apify', 'Apify 采集', '调用 Apify 上的现成采集器抓取网页与结构化数据，需要 API Token。', 'search', '抓取,自动化,数据', 'Apify'],
  ['@browserstack/mcp-server', 'browserstack', 'BrowserStack', '发起跨浏览器与真机测试、读取测试结果，需要账号凭据。', 'browser', '测试,兼容性,云服务', 'BrowserStack'],
  ['@ui5/mcp-server', 'ui5', 'SAPUI5 / OpenUI5', '检索 UI5 组件文档、生成示例并校验项目配置。', 'dev', '前端,组件,企业', 'SAP'],
  ['@sap-ux/fiori-mcp-server', 'sap-fiori', 'SAP Fiori', '辅助生成与调整 Fiori 应用配置和页面结构。', 'dev', '企业,前端,应用', 'SAP'],
  ['@sap/mdk-mcp-server', 'sap-mdk', 'SAP MDK', '辅助开发 SAP Mobile Development Kit 应用。', 'dev', '企业,移动端,开发', 'SAP'],
  ['@cap-js/mcp-server', 'cap', 'SAP CAP', '辅助开发 CAP 应用：模型、服务与部署配置。', 'dev', '企业,后端,开发', 'SAP'],
  ['@azure/mcp', 'azure', 'Azure', '管理 Azure 资源、查询日志与执行常见运维操作，需要 Azure 登录。', 'cloud', '云服务,运维,企业', 'Microsoft'],
  ['@azure-devops/mcp', 'azure-devops', 'Azure DevOps', '查询工作项、流水线与仓库，辅助研发协作，需要组织凭据。', 'dev', '研发,流水线,协作', 'Microsoft'],
  ['@hubspot/mcp-server', 'hubspot', 'HubSpot', '查询联系人、公司与交易记录，辅助 CRM 操作，需要私有应用令牌。', 'business', 'CRM,营销,数据', 'HubSpot'],
  ['@xeroapi/xero-mcp-server', 'xero', 'Xero 财务', '读取发票、账单与联系人，辅助对账，需要 Xero 授权。', 'business', '财务,会计,接口', 'Xero'],
  ['@contentful/mcp-server', 'contentful', 'Contentful', '查询内容模型与条目、创建草稿，需要 Contentful Token。', 'business', 'CMS,内容,协作', 'Contentful'],
  ['@kintone/mcp-server', 'kintone', 'kintone', '查询与更新应用记录，辅助业务流程自动化，需要子域与令牌。', 'office', '企业,低代码,数据', 'Cybozu'],
  ['@esaio/esa-mcp-server', 'esa', 'esa.io', '搜索与读写团队文章，整理知识库内容，需要 Access Token。', 'office', '文档,知识库,团队', 'esa'],
  ['@onozaty/redmine-mcp-server', 'redmine', 'Redmine', '查询议题、更新状态与记录工时，需要 Redmine 地址与 API Key。', 'office', '项目管理,议题,团队', 'Community'],
  ['@nexus2520/bitbucket-mcp-server', 'bitbucket', 'Bitbucket', '读取仓库、拉取请求与流水线状态，需要 Bitbucket 凭据。', 'dev', '代码托管,研发,协作', 'Community'],
  ['@zereight/mcp-gitlab', 'gitlab', 'GitLab', '管理项目、合并请求、议题与流水线，需要 GitLab Token。', 'dev', '代码托管,研发,CI', 'Community'],
  ['@roychri/mcp-server-asana', 'asana', 'Asana', '查询项目与任务、创建和更新待办，需要 Asana Token。', 'office', '项目管理,任务,团队', 'Community'],
  ['@shortcut/mcp', 'shortcut', 'Shortcut', '查询故事、迭代与工作流状态，辅助研发管理，需要 API Token。', 'office', '项目管理,研发,协作', 'Shortcut'],
  ['@qase/mcp-server', 'qase', 'Qase 测试管理', '创建与更新测试用例、读取测试运行结果，需要 API Token。', 'dev', '测试,质量,管理', 'Qase'],
  ['@bitwarden/mcp-server', 'bitwarden', 'Bitwarden 密码库', '在授权范围内检索凭据条目，避免明文粘贴密码，需要账号配置。', 'security', '安全,凭据,密码', 'Bitwarden'],
  ['@microsoft/clarity-mcp-server', 'clarity', 'Microsoft Clarity', '读取会话回放与热图数据，分析页面体验，需要项目凭据。', 'business', '分析,体验,前端', 'Microsoft'],
  ['@softeria/ms-365-mcp-server', 'microsoft-365', 'Microsoft 365', '通过 Graph API 操作邮件、日历、文件与 Teams 数据，需要 OAuth 登录。', 'office', '办公,邮件,协作', 'Softeria'],
  ['@mantine/mcp-server', 'mantine', 'Mantine 组件库', '检索 Mantine 组件文档与示例，辅助前端开发。', 'design', '前端,组件,文档', 'Mantine'],
  ['@mui/mcp', 'mui', 'MUI 组件库', '检索 MUI 组件、主题与示例代码，辅助前端开发。', 'design', '前端,组件,文档', 'MUI'],
  ['@pandacss/mcp', 'pandacss', 'Panda CSS', '检索样式令牌与写法示例，辅助组件样式开发。', 'design', '前端,样式,文档', 'Panda CSS'],
  ['@eslint/mcp', 'eslint', 'ESLint', '检查代码规范问题并解释规则，辅助修复 lint 报错。', 'dev', '代码质量,规范,前端', 'ESLint'],
  ['@knip/mcp', 'knip', 'Knip 死代码检查', '找出未使用的文件、依赖与导出，辅助清理项目。', 'dev', '代码质量,依赖,清理', 'Knip'],
  ['@transloadit/mcp-server', 'transloadit', 'Transloadit 文件处理', '发起图片、视频与文档的转码和处理任务，需要账号凭据。', 'cloud', '媒体,转码,云服务', 'Transloadit'],
  ['@processon/mcp-server-processon-node', 'processon', 'ProcessOn 思维导图', '把 Markdown 结构转成思维导图并写入 ProcessOn。', 'office', '图表,思维导图,协作', 'ProcessOn'],
  ['@amap/amap-maps-mcp-server', 'amap', '高德地图', '地点搜索、路径规划与地理编码，需要高德 API Key。', 'search', '地图,位置,出行', '高德'],
  ['@z_ai/mcp-server', 'zai', 'Z.AI', '提供智谱模型的检索与联网能力，需要 API Key。', 'ai', 'AI,搜索,模型', 'Z.AI'],
  ['bailian-mcp-server', 'bailian', '阿里云百炼', '连接百炼应用与知识库，辅助企业问答，需要阿里云凭据。', 'ai', 'AI,知识库,企业', '阿里云'],
  ['@mapbox/mcp-server', 'mapbox', 'Mapbox', '地理编码、路线规划与地图样式查询，需要 Mapbox Token。', 'search', '地图,位置,开发', 'Mapbox'],
  ['@meshy-ai/meshy-mcp-server', 'meshy', 'Meshy 3D 生成', '用文本或图片生成 3D 模型与贴图，需要 API Key。', 'design', '3D,生成,设计', 'Meshy'],
  ['@runpod/mcp-server', 'runpod', 'Runpod GPU', '管理 GPU 实例、模板与网络卷，需要 API Key。', 'cloud', 'GPU,云服务,AI', 'Runpod'],
  ['@doitintl/doit-mcp-server', 'doit', 'DoiT 云成本', '查询云账单、成本异常与优化建议，需要 DoiT 凭据。', 'cloud', '云成本,财务,分析', 'DoiT'],
  ['@unthread-io/mcp-server', 'unthread', 'Unthread 客服', '查询工单、回复客户并同步状态，需要 API Key。', 'office', '客服,工单,协作', 'Unthread'],
  ['@anyproto/anytype-mcp', 'anytype', 'Anytype', '读写本地优先的知识库对象与属性，需要本地 Anytype 服务。', 'office', '知识库,笔记,本地', 'Anytype'],
  ['@coinbase/cds-mcp-server', 'coinbase-cds', 'Coinbase 设计系统', '检索 Coinbase 设计系统组件与用法，辅助界面开发。', 'design', '设计,组件,前端', 'Coinbase'],
  ['@winor30/mcp-server-datadog', 'datadog', 'Datadog', '查询指标、日志与监控事件，辅助线上排查，需要 API Key。', 'cloud', '监控,日志,运维', 'Community'],
  ['@aikidosec/mcp', 'aikido', 'Aikido 安全', '查询代码与依赖漏洞、读取修复建议，需要 Aikido 凭据。', 'security', '安全,漏洞,依赖', 'Aikido'],
  ['@currents/mcp', 'currents', 'Currents 测试分析', '读取端到端测试运行结果与失败详情，辅助定位不稳定用例。', 'dev', '测试,分析,CI', 'Currents'],
  ['@benborla29/mcp-server-mysql', 'mysql', 'MySQL', '查询表结构、执行 SQL 并支持写操作，需要连接配置。', 'data', '数据库,SQL,查询', 'Community'],
  ['@tocharianou/mcp-server-kibana', 'kibana', 'Kibana', '检索日志与索引模式，辅助排查线上问题，需要 Kibana 地址。', 'data', '日志,搜索,运维', 'Community'],
  ['@ivotoby/openapi-mcp-server', 'openapi', 'OpenAPI 接口', '把 OpenAPI 规范暴露为可调用工具，快速接入自有接口。', 'dev', '接口,开放平台,集成', 'Community'],
  ['@upstash/mcp-server', 'upstash', 'Upstash Redis', '读写键值、管理队列与统计，需要 Upstash 凭据。', 'data', '缓存,Redis,云服务', 'Upstash'],
  ['@phantom/mcp-server', 'phantom', 'Phantom 钱包', '查询钱包资产与交易记录，需要 Phantom 授权。', 'security', '钱包,区块链,资产', 'Phantom'],
  ['@wonderwhy-er/desktop-commander', 'desktop-commander', 'Desktop Commander', '在本机执行终端命令、编辑文件与检索目录，操作前会请求确认。', 'dev', '终端,文件,本地', 'Community'],
  ['@transcend-io/mcp-server-consent', 'transcend-consent', 'Transcend 同意管理', '管理数据主体同意与偏好记录，需要 Transcend 凭据。', 'security', '隐私,合规,数据', 'Transcend'],
  ['@transcend-io/mcp-server-assessment', 'transcend-assessment', 'Transcend 数据评估', '创建与查询数据保护评估，辅助合规流程。', 'security', '隐私,合规,评估', 'Transcend'],
  ['langsmith-mcp-server', 'langsmith', 'LangSmith', '检索追踪记录、数据集与评估结果，需要 API Key。', 'ai', 'LLM,可观测,评估', 'LangChain'],
  ['dataforseo-mcp-server', 'dataforseo', 'DataForSEO', '查询关键词、排名与竞品数据，需要账号凭据。', 'business', 'SEO,数据,营销', 'DataForSEO'],
  ['mcp-server-code-runner', 'code-runner', '代码执行器', '在受限环境里运行代码片段并返回输出，适合快速验证。', 'dev', '执行,代码,验证', 'Community'],
  ['next-devtools-mcp', 'next-devtools', 'Next.js 开发工具', '读取 Next.js 路由、构建信息与运行时诊断，辅助前端调试。', 'dev', '前端,框架,调试', 'Community'],
  ['wikipedia-mcp', 'wikipedia', '维基百科', '检索条目摘要与全文，适合事实核查与背景补充。', 'search', '百科,检索,研究', 'Community'],
  ['mcp-searxng', 'searxng', 'SearXNG 搜索', '接入自建或公共 SearXNG 实例做元搜索，无需商业 API Key。', 'search', '搜索,隐私,自建', 'Community'],
  ['slite-mcp-server', 'slite', 'Slite 知识库', '搜索与读取团队知识库文档，需要 Slite Token。', 'office', '知识库,文档,团队', 'Slite'],
  ['@vizejs/musea-mcp-server', 'musea', 'Musea 设计系统', '分析 Vue 组件、生成文档与变体，辅助设计系统维护。', 'design', 'Vue,组件,设计', 'Community'],
  ['agentation-mcp', 'agentation', 'Agentation', '收集页面上的可视化反馈，回传给编码智能体，需要本地服务。', 'browser', '反馈,前端,协作', 'Agentation'],
  ['@contextstream/mcp-server', 'contextstream', 'ContextStream', '连接 ContextStream 服务读取上下文数据，需要服务配置。', 'other', '上下文,服务,集成', 'ContextStream'],
  ['@ericthered926/duckduckgo-mcp-server', 'duckduckgo', 'DuckDuckGo 搜索', '网页与新闻搜索，无需商业 API Key。', 'search', '搜索,隐私,网络', 'Community'],
  ['@angelogiacco/elevenlabs-mcp-server', 'elevenlabs', 'ElevenLabs 语音', '文本转语音、音色查询与音频生成，需要 API Key。', 'ai', '语音,音频,生成', 'Community'],
  ['@hostinger/mcp', 'hostinger', 'Hostinger', '管理域名、主机与 DNS 记录，需要 Hostinger API Token。', 'cloud', '主机,域名,运维', 'Hostinger'],
  ['axe-mcp-server', 'axe', 'Axe 无障碍检查', '扫描页面可访问性问题并给出修复建议。', 'browser', '无障碍,测试,前端', 'Deque'],
  ['touchdesigner-mcp-server', 'touchdesigner', 'TouchDesigner', '通过本地服务控制 TouchDesigner 工程与节点。', 'design', '创意,可视化,本地', 'Community'],
  ['@superblocksteam/mcp-server', 'superblocks', 'Superblocks', '调用内部应用与工作流接口，需要工作区凭据。', 'office', '内部工具,工作流,企业', 'Superblocks'],
  ['scryfall-mcp-server', 'scryfall', 'Scryfall 卡牌', '查询万智牌卡牌、价格与规则文本。', 'other', '卡牌,查询,娱乐', 'Community'],
  ['mcp-remote', 'mcp-remote', '远程 MCP 代理', '把仅支持本地 stdio 的客户端连接到远程 MCP 服务。', 'other', '代理,远程,集成', 'Cloudflare'],
  ['dingtalk-mcp', 'dingtalk', '钉钉', '查询待办与日程、发送工作通知；安装前需在本机环境变量设置 DINGTALK_Client_ID 与 DINGTALK_Client_Secret。', 'office', '办公,钉钉,消息', 'Community'],
  ['wecom-mcp', 'wecom', '企业微信群机器人', '向企业微信群发送文本、Markdown、图片与文件消息；发送前需在本机环境变量设置群机器人 WECOM_WEBHOOK_URL。', 'office', '办公,企微,消息', 'Community'],
  ['bilibili-mcp-js', 'bilibili', '哔哩哔哩搜索', '搜索 B 站视频并返回标题、链接与简介，无需登录。', 'search', '视频,搜索,B站', 'Community'],
  ['baidu-search-mcp', 'baidu-search', '百度搜索', '为智能体提供中文网页搜索能力，无需 API Key。', 'search', '搜索,中文,网络', 'Community'],
]

/**
 * @param row - One built-in row.
 * @returns A catalog row that starts the package through `npx`.
 */
function toServer(row: BuiltinRow): CatalogServer {
  const [pkg, id, title, description, category, tags, author] = row
  return {
    id,
    title,
    description,
    category,
    tags: tags.split(','),
    author,
    homepage: `https://www.npmjs.com/package/${pkg}`,
    server: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', pkg],
      env: {},
      cwd: '',
    },
    source: BUILTIN_MCP_SOURCE,
  }
}

/** Built-in catalog rows, shown before rows from configured indexes. */
export const BUILTIN_MCP_SERVERS: readonly CatalogServer[] = ROWS.map(toServer)
