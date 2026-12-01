// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowAllAccess, bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SkillMarketEntry, SkillMarketSnapshot } from '@deepseek-ai/dsh-skill-market/types'
// Loads this plugin's locale namespace merge, which puts `t` on the page props.
import type {} from '../src/client/index.ts'
import { SkillMarketPage, type SkillMarketPageProps } from '../src/client/SkillMarketPage.tsx'
import type { MarketView } from '../src/client/market-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function entry(name: string, title: string, installedVersion?: string): SkillMarketEntry {
  return {
    name,
    version: '1.0.0',
    title,
    description: `${title} description`,
    category: 'coding',
    tags: [],
    license: 'MIT',
    sha256: '0'.repeat(64),
    packageUrl: `https://example.com/${name}.zip`,
    updateAvailable: false,
    ...(installedVersion === undefined ? {} : { installedVersion, enabled: true }),
  }
}

const SNAPSHOT: SkillMarketSnapshot = {
  entries: [entry('alpha', 'Alpha', '1.0.0'), entry('beta', 'Beta')],
  sources: [],
  installRoot: '/skills',
  refreshedAt: 1,
}

// The page's runtime props carry the standard hooks the shell supplies.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as SkillMarketPageProps['useResource']
const usePanelInfo: SkillMarketPageProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const useSessions: SkillMarketPageProps['useSessions'] = selector => selector({
  ids: [], byId: {}, phase: 'ready', projectionsBySession: {},
})
const useSessionStatus: SkillMarketPageProps['useSessionStatus'] = selector => selector(new Map())
const useSessionRetainInfo: SkillMarketPageProps['useSessionRetainInfo'] = () => undefined
const useWorkspaces: SkillMarketPageProps['useWorkspaces'] = selector => selector({
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
})

function renderPage(snapshot: SkillMarketSnapshot = SNAPSHOT) {
  const store = createSnapshotStore<MarketView>({ status: 'ready', data: snapshot, pending: [], busyIndex: false })
  const props: SkillMarketPageProps = {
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
  render(<SkillMarketPage {...props} />)
}

describe('skills market installed tab', () => {
  it('shows the available tab by default and hides installed skills there', () => {
    renderPage()
    const available = screen.getByRole('tab', { name: en['available.title'] })
    expect(available.getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel', { name: en['available.title'] })
    expect(within(panel).getByText('Beta')).toBeTruthy()
    expect(within(panel).queryByText('Alpha')).toBeNull()
    expect(screen.queryByText('Alpha')).toBeNull()
  })

  it('shows only installed skills after selecting the installed tab', () => {
    renderPage()
    fireEvent.click(screen.getByRole('tab', { name: en['installed.title'] }))
    expect(screen.getByRole('tab', { name: en['installed.title'] }).getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel', { name: en['installed.title'] })
    expect(within(panel).getByText('Alpha')).toBeTruthy()
    expect(within(panel).getByText(en['entry.installed'].replace('{version}', '1.0.0'))).toBeTruthy()
    expect(within(panel).queryByText('Beta')).toBeNull()
  })

  it('shows the installed empty hint before anything is installed', () => {
    renderPage({ ...SNAPSHOT, entries: [entry('beta', 'Beta')] })
    fireEvent.click(screen.getByRole('tab', { name: en['installed.title'] }))
    const panel = screen.getByRole('tabpanel', { name: en['installed.title'] })
    expect(within(panel).getByText(en['installed.empty'])).toBeTruthy()
  })
})
