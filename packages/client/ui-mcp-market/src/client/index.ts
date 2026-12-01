/**
 * MCP market, browser half: the **MCP** entry of the sidebar and the market
 * page it opens in the main column. The page reads the Host catalog of
 * configured index sources, installs servers, mounts and unmounts them, and
 * edits the page-owned index list through the `mcpMarket` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: the mounted namespace and the wire vocabulary it sends.
import type {} from '@deepseek-ai/dsh-mcp-market/remote'
import { McpMarketIcon } from './McpMarketIcon.tsx'
import { McpMarketPage } from './McpMarketPage.tsx'
import { createMarketSource, type McpMarketInjected } from './mcp-store.ts'
import { en, NS, zh, type McpMarketKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** MCP market page copy. */
    'mcp.market': McpMarketKey
  }
}

/** Services required by the sidebar registration and the market Remote. */
export const inject = ['slots', 'locale', 'remote', 'remote.mcpMarket']

/** The id shared by the sidebar entry and the main panel it opens. */
const PANEL_ID = 'mcp' as MainPanelId

/**
 * Contribute the MCP entry to the sidebar with the market page it opens.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-mcp-market: dictionaries')
  const t = ctx.locale.bind(NS)
  const market = createMarketSource(ctx.remote.mcpMarket)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): McpMarketInjected => market,
  }, McpMarketPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 30,
    locale: NS,
    label: () => t('panel'),
  }, McpMarketIcon))
}
