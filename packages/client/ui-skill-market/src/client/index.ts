/**
 * Skills market, browser half: the **Skills** entry of the sidebar and the
 * market page it opens in the main column. The page reads the Host catalog of
 * configured index sources, installs, updates, enables, disables, and removes
 * installed skills, and edits the page-owned index list through the
 * `skillMarket` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: the mounted namespace and the wire vocabulary it sends.
import type {} from '@deepseek-ai/dsh-skill-market/remote'
import { SkillMarketIcon } from './SkillMarketIcon.tsx'
import { SkillMarketPage } from './SkillMarketPage.tsx'
import { createMarketSource, type SkillMarketInjected } from './market-store.ts'
import { en, NS, zh, type SkillMarketKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Skills market page copy. */
    'skills.market': SkillMarketKey
  }
}

/** Services required by the sidebar registration and the market Remote. */
export const inject = ['slots', 'locale', 'remote', 'remote.skillMarket']

/** The id shared by the sidebar entry and the main panel it opens. */
const PANEL_ID = 'skills' as MainPanelId

/**
 * Contribute the Skills entry to the sidebar with the market page it opens.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-skill-market: dictionaries')
  const t = ctx.locale.bind(NS)
  const market = createMarketSource(ctx.remote.skillMarket)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): SkillMarketInjected => market,
  }, SkillMarketPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 20,
    locale: NS,
    label: () => t('panel'),
  }, SkillMarketIcon))
}
