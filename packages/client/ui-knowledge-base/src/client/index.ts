/**
 * Knowledge, browser half: the **知识库** entry of the sidebar and the notes page
 * it opens in the main column. Entries are read and written through the
 * `knowledgeBase` Remote; searching and filtering stay local to the page.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: the mounted namespace and the wire vocabulary it sends.
import type {} from '@deepseek-ai/dsh-knowledge-base/remote'
import { KnowledgeBaseIcon } from './KnowledgeBaseIcon.tsx'
import { KnowledgeBasePage } from './KnowledgeBasePage.tsx'
import { createKnowledgeSource, type KnowledgeInjected } from './knowledge-store.ts'
import { en, NS, zh, type KnowledgeBaseKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Knowledge page copy. */
    'knowledge.base': KnowledgeBaseKey
  }
}

/** Services required by the sidebar registration and the knowledge Remote. */
export const inject = ['slots', 'locale', 'remote', 'remote.knowledgeBase']

/** The id shared by the sidebar entry and the main panel it opens. */
const PANEL_ID = 'knowledge' as MainPanelId

/**
 * Contribute the Knowledge entry to the sidebar with the notes page it opens.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-knowledge-base: dictionaries')
  const t = ctx.locale.bind(NS)
  const knowledge = createKnowledgeSource(ctx.remote.knowledgeBase)
  ctx.effect(
    () => ctx.remote.$on('knowledge-base/changed', () => { knowledge.refresh() }),
    'ui-knowledge-base: change notifications',
  )
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): KnowledgeInjected => knowledge,
  }, KnowledgeBasePage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 10,
    locale: NS,
    label: () => t('panel'),
  }, KnowledgeBaseIcon))
}
