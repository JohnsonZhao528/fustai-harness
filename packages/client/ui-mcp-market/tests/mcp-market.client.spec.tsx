// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { McpMarketEntry, McpMarketSnapshot } from '@deepseek-ai/dsh-mcp-market/types'
// Loads this plugin's locale namespace merge, which puts `t` on the page props.
import type {} from '../src/client/index.ts'
import { McpMarketPage, type McpMarketPageProps } from '../src/client/McpMarketPage.tsx'
import type { MarketView } from '../src/client/mcp-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function entry(
  id: string,
  title: string,
  installed: boolean,
  category: McpMarketEntry['category'] = 'other',
): McpMarketEntry {
  return {
    id,
    title,
    description: `${title} description`,
    category,
    tags: [],
    server: { transport: 'stdio', command: 'node' },
    installed,
    ...(installed ? { enabled: true, installedAt: 1 } : {}),
  }
}

const SNAPSHOT: McpMarketSnapshot = {
  entries: [entry('alpha', 'Alpha', true), entry('beta', 'Beta', false)],
  sources: [],
  refreshedAt: 1,
}

// The page's runtime props carry the standard hooks the shell supplies.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as McpMarketPageProps['useResource']
const usePanelInfo: McpMarketPageProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const useSessions: McpMarketPageProps['useSessions'] = selector => selector({
  ids: [], byId: {}, phase: 'ready', projectionsBySession: {},
})
const useSessionStatus: McpMarketPageProps['useSessionStatus'] = selector => selector(new Map())
const useSessionRetainInfo: McpMarketPageProps['useSessionRetainInfo'] = () => undefined
const useWorkspaces: McpMarketPageProps['useWorkspaces'] = selector => selector({
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
})

function renderPage(snapshot: McpMarketSnapshot = SNAPSHOT) {
  const store = createSnapshotStore<MarketView>({ status: 'ready', data: snapshot, pending: [], busyIndex: false })
  const props: McpMarketPageProps = {
    ...allowAllAccess,
    useResource,
    usePanelInfo,
    useSessions,
    useSessionStatus,
    useSessionRetainInfo,
    useWorkspaces,
    t,
    useMarket: bindSnapshotSelector(store),
    onRetry: vi.fn(async () => {}),
    onRefresh: vi.fn(async () => {}),
    onInstall: vi.fn(async () => {}),
    onRemove: vi.fn(async () => {}),
    onSetEnabled: vi.fn(async () => {}),
    onAddIndex: vi.fn(async () => {}),
    onRemoveIndex: vi.fn(async () => {}),
    onDismissNotice: vi.fn(),
  }
  render(<McpMarketPage {...props} />)
}

describe('mcp market installed tab', () => {
  it('shows the available tab by default and hides installed servers there', () => {
    renderPage()
    const available = screen.getByRole('tab', { name: en['available.title'] })
    expect(available.getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel', { name: en['available.title'] })
    expect(within(panel).getByText('Beta')).toBeTruthy()
    expect(within(panel).queryByText('Alpha')).toBeNull()
    expect(screen.queryByText('Alpha')).toBeNull()
  })

  it('shows only installed servers after selecting the installed tab', () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: en['installed.title'] }))
    expect(screen.getByRole('tab', { name: en['installed.title'] }).getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel', { name: en['installed.title'] })
    expect(within(panel).getByText('Alpha')).toBeTruthy()
    expect(within(panel).getByRole('button', { name: en['entry.disable'] })).toBeTruthy()
    expect(within(panel).queryByText('Beta')).toBeNull()
  })

  it('shows the installed empty hint before anything is installed', () => {
    renderPage({ ...SNAPSHOT, entries: [entry('beta', 'Beta', false)] })
    fireEvent.click(screen.getByRole('tab', { name: en['installed.title'] }))
    const panel = screen.getByRole('tabpanel', { name: en['installed.title'] })
    expect(within(panel).getByText(en['installed.empty'])).toBeTruthy()
  })
})

describe('mcp market category filter', () => {
  it('lists only categories present in the catalog and filters rows by the selected one', () => {
    renderPage({
      ...SNAPSHOT,
      entries: [entry('alpha', 'Alpha', false, 'dev'), entry('beta', 'Beta', false, 'data')],
    })
    expect(screen.getByRole('button', { name: en['category.dev'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['category.data'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['category.search'] })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['category.dev'] }))
    const panel = screen.getByRole('tabpanel', { name: en['available.title'] })
    expect(within(panel).getByText('Alpha')).toBeTruthy()
    expect(within(panel).queryByText('Beta')).toBeNull()
  })
})
