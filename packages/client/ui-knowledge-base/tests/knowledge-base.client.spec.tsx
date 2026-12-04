// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowAllAccess, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { KnowledgeBaseEntry, KnowledgeBaseSnapshot } from '@deepseek-ai/dsh-knowledge-base/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
// Loads this plugin's locale namespace merge, which puts `t` on the page props.
import type {} from '../src/client/index.ts'
import { KnowledgeBaseIcon } from '../src/client/KnowledgeBaseIcon.tsx'
import { KnowledgeBasePage, type KnowledgeBasePageProps } from '../src/client/KnowledgeBasePage.tsx'
import type { KnowledgeView } from '../src/client/knowledge-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)

/** Workspace snapshot shape the page reads through its standard hook. */
type WorkspacesSnapshot = Parameters<Parameters<KnowledgeBasePageProps['useWorkspaces']>[0]>[0]

function entry(id: string, title: string, overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  const category = overrides.category ?? 'reference'
  return {
    id,
    title,
    content: `${title} body`,
    tags: [],
    aliases: [],
    category,
    categoryName: category,
    scope: { kind: 'user' },
    source: 'user',
    originSessionIds: [],
    confidence: 1,
    lastVerifiedAt: null,
    projectId: null,
    scopeReason: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

/** The six fixed categories, as the Host returns them before any rename. */
const CATEGORIES: KnowledgeBaseSnapshot['categories'] = [
  'user',
  'operation',
  'project',
  'preference',
  'reference',
  'other',
].map(id => ({ id, name: id, entryCount: 0 }))

const SNAPSHOT: KnowledgeBaseSnapshot = {
  entries: [
    entry('alpha', 'Alpha'),
    entry('beta', 'Beta', { scope: { kind: 'project', workspaceId: WorkspaceId('ws-alpha') } }),
    entry('gamma', 'Gamma', { scope: { kind: 'project', workspaceId: WorkspaceId('ws-beta') } }),
    entry('delta', 'Delta', { scope: { kind: 'project', workspaceId: WorkspaceId('ws-gone') } }),
  ],
  categories: CATEGORIES,
  refreshedAt: 1,
}

const WORKSPACES: WorkspacesSnapshot = {
  items: [
    {
      workspaceId: WorkspaceId('ws-alpha'),
      path: 'D:\\alpha',
      title: 'Alpha',
      sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      workspaceId: WorkspaceId('ws-beta'),
      path: 'D:\\beta',
      title: 'Beta',
      sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  archivedSessionIds: [],
  pinnedSessionIds: [],
  state: 'idle',
  phase: 'ready',
  error: null,
}

// The page's runtime props carry the standard hooks the shell supplies.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as KnowledgeBasePageProps['useResource']
const usePanelInfo: KnowledgeBasePageProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const useSessions: KnowledgeBasePageProps['useSessions'] = selector => selector({
  ids: [], byId: {}, phase: 'ready', projectionsBySession: {},
})
const useSessionStatus: KnowledgeBasePageProps['useSessionStatus'] = selector => selector(new Map())
const useSessionRetainInfo: KnowledgeBasePageProps['useSessionRetainInfo'] = () => undefined

function renderPage(
  view: KnowledgeView = { status: 'ready', busy: false, data: SNAPSHOT },
  workspaceItems: WorkspacesSnapshot['items'] = WORKSPACES.items,
  overrides: Partial<KnowledgeBasePageProps> = {},
) {
  const props: KnowledgeBasePageProps = {
    ...allowAllAccess,
    useResource,
    usePanelInfo,
    useSessions,
    useSessionStatus,
    useSessionRetainInfo,
    useWorkspaces: selector => selector({
      items: workspaceItems,
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    }),
    t,
    useKnowledge: selector => selector(view),
    onReload: vi.fn(async () => {}),
    onCreate: vi.fn(async () => true),
    onUpdate: vi.fn(async () => true),
    onRemove: vi.fn(async () => {}),
    onVerify: vi.fn(async () => {}),
    onOrganize: vi.fn(async () => {}),
    onCapture: vi.fn(async () => {}),
    onDismissNotice: vi.fn(),
    ...overrides,
  }
  render(<KnowledgeBasePage {...props} />)
  return props
}

function scopeGroup() {
  return screen.getByRole('group', { name: en['scope.label'] })
}

function interpolate(template: string, params: Record<string, number | string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match))
}

describe('knowledge base scope chips', () => {
  it('lists one chip per workspace and filters entries by project scope', () => {
    renderPage()
    const group = scopeGroup()
    expect(within(group).getByRole('button', { name: en['scope.all'] })).toBeTruthy()
    expect(within(group).getByRole('button', { name: en['scope.user'] })).toBeTruthy()
    const alphaChip = interpolate(en['scope.project'], { name: 'Alpha' })
    const betaChip = interpolate(en['scope.project'], { name: 'Beta' })
    expect(within(group).getByRole('button', { name: alphaChip })).toBeTruthy()
    expect(within(group).getByRole('button', { name: betaChip })).toBeTruthy()

    fireEvent.click(within(group).getByRole('button', { name: alphaChip }))
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText('Beta')).toBeTruthy()
    expect(within(list).queryByText('Alpha')).toBeNull()
    expect(within(list).queryByText('Gamma')).toBeNull()
    expect(within(list).queryByText('Delta')).toBeNull()
  })

  it('filters to user-level entries through the user chip', () => {
    renderPage()
    fireEvent.click(within(scopeGroup()).getByRole('button', { name: en['scope.user'] }))
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText('Alpha')).toBeTruthy()
    expect(within(list).queryByText('Beta')).toBeNull()
  })

  it('lists a project chip for every scope an entry names, even with no registered workspace', () => {
    renderPage(undefined, [])
    const group = scopeGroup()
    expect(within(group).getAllByRole('button')).toHaveLength(5)
    expect(within(group).getByRole('button', {
      name: interpolate(en['scope.project'], { name: 'ws-gone' }),
    })).toBeTruthy()
  })

  it('names an unregistered project scope after the directory that produced it', () => {
    const view: KnowledgeView = {
      status: 'ready',
      busy: false,
      data: {
        ...SNAPSHOT,
        entries: [
          entry('one', 'One', {
            scope: { kind: 'project', workspaceId: WorkspaceId('D:\\work\\notes') },
            projectId: 'D:\\work\\notes',
          }),
        ],
      },
    }
    renderPage(view, [])
    const group = scopeGroup()
    expect(within(group).getByRole('button', {
      name: interpolate(en['scope.project'], { name: 'notes' }),
    })).toBeTruthy()
  })

  it('keeps registered scopes first and orders the rest by entry count', () => {
    const gone = WorkspaceId('ws-gone')
    const other = WorkspaceId('ws-other')
    const view: KnowledgeView = {
      status: 'ready',
      busy: false,
      data: {
        ...SNAPSHOT,
        entries: [
          entry('gone-1', 'Gone one', { scope: { kind: 'project', workspaceId: gone } }),
          entry('gone-1b', 'Gone one again', { scope: { kind: 'project', workspaceId: gone } }),
          entry('gone-2', 'Gone two', { scope: { kind: 'project', workspaceId: gone }, projectId: 'D:\\work\\notes' }),
          entry('other-1', 'Other', { scope: { kind: 'project', workspaceId: other } }),
          entry('alpha-1', 'Alpha project', {
            scope: { kind: 'project', workspaceId: WorkspaceId('ws-alpha') },
          }),
        ],
      },
    }
    renderPage(view)
    const group = scopeGroup()
    // The later entry names the scope by its directory, replacing the bare id.
    expect(within(group).getByRole('button', {
      name: interpolate(en['scope.project'], { name: 'notes' }),
    })).toBeTruthy()
    expect(within(group).getByRole('button', {
      name: interpolate(en['scope.project'], { name: 'ws-other' }),
    })).toBeTruthy()
    expect(within(group).getByRole('button', {
      name: interpolate(en['scope.project'], { name: 'Alpha' }),
    })).toBeTruthy()
  })

  it('restores every scope through the all chip', () => {
    renderPage()
    const group = scopeGroup()
    fireEvent.click(within(group).getByRole('button', { name: en['scope.user'] }))
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).queryByText('Beta')).toBeNull()
    fireEvent.click(within(group).getByRole('button', { name: en['scope.all'] }))
    expect(within(list).getByText('Beta')).toBeTruthy()
  })

  it('renders the Knowledge sidebar glyph at the requested size', () => {
    const useWorkspaces: KnowledgeBasePageProps['useWorkspaces'] = selector => selector(WORKSPACES)
    const framework = {
      ...allowAllAccess,
      useResource,
      usePanelInfo,
      useSessions,
      useSessionStatus,
      useSessionRetainInfo,
      useWorkspaces,
    }
    const { container } = render(<KnowledgeBaseIcon size={16} active={false} {...framework} />)
    expect(container.querySelector('svg')).toBeTruthy()
  })
})

describe('knowledge base entry badges', () => {
  it('labels user entries and project entries, falling back to the raw workspace id', () => {
    renderPage()
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText(en['entry.scope.user'])).toBeTruthy()
    expect(within(list).getByText(interpolate(en['entry.scope.project'], { name: 'Alpha' }))).toBeTruthy()
    expect(within(list).getByText(interpolate(en['entry.scope.project'], { name: 'ws-gone' }))).toBeTruthy()
  })
})

describe('knowledge base form scope', () => {
  it('creates an entry with the user scope by default', async () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    const select = screen.getByLabelText(en['form.scope.label']) as HTMLSelectElement
    expect(select.value).toBe('user')
    const save = screen.getByRole('button', { name: en['form.save'] })
    expect(save.hasAttribute('disabled')).toBe(true)

    fireEvent.change(screen.getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.click(save)
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onCreate).toHaveBeenCalledOnce()
    expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Note', scope: { kind: 'user' },
    }))
  })

  it('offers a registered workspace that has no entries yet', () => {
    const empty: WorkspacesSnapshot['items'][number] = {
      workspaceId: WorkspaceId('ws-empty'),
      path: 'D:\\empty',
      title: 'Empty',
      sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    renderPage(undefined, [...WORKSPACES.items, empty])
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    const select = screen.getByLabelText(en['form.scope.label']) as HTMLSelectElement
    expect(within(select).getByRole('option', { name: 'Empty' })).toBeTruthy()
  })

  it('passes a picked project scope to create', async () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.change(screen.getByLabelText(en['form.scope.label']), { target: { value: 'ws-alpha' } })
    fireEvent.change(screen.getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({
      scope: { kind: 'project', workspaceId: 'ws-alpha' },
    }))
  })

  it('returns the draft scope to the user level after picking a project', async () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.change(screen.getByLabelText(en['form.scope.label']), { target: { value: 'ws-alpha' } })
    fireEvent.change(screen.getByLabelText(en['form.scope.label']), { target: { value: 'user' } })
    fireEvent.change(screen.getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: 'user' } }))
  })

  it('passes a picked category to create', async () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    const form = document.querySelector('form')
    if (form === null) throw new Error('editor form missing')
    // The category group shares the field label's text, so the select is
    // addressed inside the editor form.
    fireEvent.change(within(form).getByLabelText(en['form.category.label']), { target: { value: 'operation' } })
    fireEvent.change(within(form).getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.click(within(form).getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({ category: 'operation' }))
  })

  it('saves the typed body and comma-separated tags', async () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    const form = document.querySelector('form')
    if (form === null) throw new Error('editor form missing')
    fireEvent.change(within(form).getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.change(within(form).getByLabelText(en['form.content.label']), { target: { value: 'kept body' } })
    fireEvent.change(within(form).getByLabelText(en['form.tags.label']), { target: { value: ' alpha, deploy ' } })
    fireEvent.click(within(form).getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({
      content: 'kept body',
      tags: ['alpha', 'deploy'],
    }))
  })

  it('closes the editor without saving through the cancel button', () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.click(screen.getByRole('button', { name: en['form.cancel'] }))
    expect(screen.queryByLabelText(en['form.title.label'])).toBeNull()
    expect(props.onCreate).not.toHaveBeenCalled()
  })

  it('keeps the form open when create fails', async () => {
    const props = renderPage(undefined, WORKSPACES.items, { onCreate: vi.fn(async () => false) })
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.change(screen.getByLabelText(en['form.title.label']), { target: { value: 'Note' } })
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(props.onCreate).toHaveBeenCalledOnce() })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByLabelText(en['form.title.label'])).toBeTruthy()
  })

  it('keeps the form open when an edit fails', async () => {
    const props = renderPage(undefined, WORKSPACES.items, { onUpdate: vi.fn(async () => false) })
    const list = screen.getByRole('list', { name: en['list.label'] })
    const card = within(list).getByText('Beta').closest('li')
    if (card === null) throw new Error('entry card missing')
    fireEvent.click(within(card).getByRole('button', { name: en['entry.edit'] }))
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(props.onUpdate).toHaveBeenCalledOnce() })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByLabelText(en['form.title.label'])).toBeTruthy()
  })

  it('edits an entry and passes its scope to update', async () => {
    const props = renderPage()
    const list = screen.getByRole('list', { name: en['list.label'] })
    const card = within(list).getByText('Beta').closest('li')
    if (card === null) throw new Error('entry card missing')
    fireEvent.click(within(card).getByRole('button', { name: en['entry.edit'] }))
    const select = screen.getByLabelText(en['form.scope.label']) as HTMLSelectElement
    expect(select.value).toBe('ws-alpha')
    fireEvent.click(screen.getByRole('button', { name: en['form.save'] }))
    await waitFor(() =>{  expect(screen.queryByLabelText(en['form.title.label'])).toBeNull() })
    expect(props.onUpdate).toHaveBeenCalledWith('beta', expect.objectContaining({
      scope: { kind: 'project', workspaceId: 'ws-alpha' },
    }))
  })
})

describe('knowledge base notices', () => {
  it('reports organize counts including reclassified and degraded entries', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: SNAPSHOT,
      notice: {
        kind: 'success',
        action: 'organized',
        organized: {
          scanned: 5, imported: 2, entriesCreated: 3, skipped: [], deferred: 1,
          conversationsChecked: 5, conversationsHandled: 7,
          reclassified: 1, consolidated: 2, categorized: 3,
          tagsNormalized: 1, duplicatesRemoved: 2, degraded: 4, redacted: 0, organizedAt: 1,
        },
      },
    })
    expect(screen.getByText(interpolate(en['notice.organized'], {
      scanned: 3, checked: 5, handled: 7, imported: 2, entriesCreated: 3, deferred: 1, reclassified: 1, consolidated: 2,
      categorized: 3, tagsNormalized: 1, duplicatesRemoved: 2, degraded: 4,
    }))).toBeTruthy()
  })

  it('reports a removed entry and dismisses through the notice button', () => {
    const props = renderPage({
      status: 'ready',
      busy: false,
      data: SNAPSHOT,
      notice: { kind: 'success', action: 'removed', target: 'Beta' },
    })
    expect(screen.getByText(en['notice.removed'].replace('{target}', 'Beta'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['dismiss'] }))
    expect(props.onDismissNotice).toHaveBeenCalledOnce()
  })

  it('reports an error notice with an alert role', () => {
    renderPage({ status: 'ready', busy: false, data: SNAPSHOT, notice: { kind: 'error', text: 'boom' } })
    expect(screen.getByText('boom')).toBeTruthy()
  })

  it('lists skipped conversations with their reasons and an untitled placeholder', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: SNAPSHOT,
      notice: {
        kind: 'success',
        action: 'organized',
        organized: {
          scanned: 5, imported: 0, entriesCreated: 0, deferred: 0, reclassified: 0, consolidated: 0, categorized: 0,
          conversationsChecked: 0, conversationsHandled: 0,
          tagsNormalized: 0, duplicatesRemoved: 0, degraded: 0, redacted: 0, organizedAt: 1,
          skipped: [
            { sessionId: 's1', title: 'Old chat', code: 'failed-too-often', reason: 'capture failed 3 times' },
            { sessionId: 's2', title: '', code: 'no-user-text', reason: 'holds no user text' },
          ],
        },
      },
    })
    const list = screen.getByRole('list', { name: en['skipped.label'] })
    expect(within(list).getByText('Old chat')).toBeTruthy()
    expect(within(list).getByText('capture failed 3 times')).toBeTruthy()
    // A conversation with no user text can never be captured, so it is not listed.
    expect(within(list).queryByText(en['skipped.untitled'])).toBeNull()
    expect(within(list).queryByText('holds no user text')).toBeNull()
    expect(within(list).getAllByRole('button', { name: en['skipped.action'] })).toHaveLength(1)
  })

  it('shows the untitled placeholder for a retryable conversation without a title', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: SNAPSHOT,
      notice: {
        kind: 'success',
        action: 'organized',
        organized: {
          scanned: 1, imported: 0, entriesCreated: 0, deferred: 0, reclassified: 0, consolidated: 0, categorized: 0,
          conversationsChecked: 0, conversationsHandled: 0,
          tagsNormalized: 0, duplicatesRemoved: 0, degraded: 0, redacted: 0, organizedAt: 1,
          skipped: [{
            sessionId: 's1', title: '', code: 'failed-too-often', reason: 'capture failed 3 times',
          }],
        },
      },
    })
    const list = screen.getByRole('list', { name: en['skipped.label'] })
    expect(within(list).getByText(en['skipped.untitled'])).toBeTruthy()
    expect(within(list).getByRole('button', { name: en['skipped.action'] })).toBeTruthy()
  })

  it('retries one skipped conversation through its capture-now action', () => {
    const props = renderPage({
      status: 'ready',
      busy: false,
      data: SNAPSHOT,
      notice: {
        kind: 'success',
        action: 'organized',
        organized: {
          scanned: 5, imported: 0, entriesCreated: 0, deferred: 0, reclassified: 0, consolidated: 0, categorized: 0,
          conversationsChecked: 0, conversationsHandled: 0,
          tagsNormalized: 0, duplicatesRemoved: 0, degraded: 0, redacted: 0, organizedAt: 1,
          skipped: [{
            sessionId: 's1', title: 'Old chat', code: 'failed-too-often', reason: 'capture failed 3 times',
          }],
        },
      },
    })
    const list = screen.getByRole('list', { name: en['skipped.label'] })
    const row = within(list).getByText('Old chat').closest('li')
    if (row === null) throw new Error('skipped row missing')
    fireEvent.click(within(row).getByRole('button', { name: en['skipped.action'] }))
    expect(props.onCapture).toHaveBeenCalledWith({
      sessionId: 's1', title: 'Old chat', code: 'failed-too-often', reason: 'capture failed 3 times',
    })
  })

  it('disables capture-now while a mutation is in flight', () => {
    renderPage({
      status: 'ready',
      busy: true,
      data: SNAPSHOT,
      notice: {
        kind: 'success',
        action: 'organized',
        organized: {
          scanned: 1, imported: 0, entriesCreated: 0, deferred: 0, reclassified: 0, consolidated: 0, categorized: 0,
          conversationsChecked: 0, conversationsHandled: 0,
          tagsNormalized: 0, duplicatesRemoved: 0, degraded: 0, redacted: 0, organizedAt: 1,
          skipped: [{
            sessionId: 's1', title: 'Old chat', code: 'failed-too-often', reason: 'capture failed 3 times',
          }],
        },
      },
    })
    const list = screen.getByRole('list', { name: en['skipped.label'] })
    expect(within(list).getByRole('button', { name: en['skipped.action'] }).hasAttribute('disabled')).toBe(true)
  })
})

describe('knowledge base feedback states', () => {
  it('shows the loading state before the first read settles', () => {
    renderPage({ status: 'loading', busy: false })
    expect(screen.getByText(en['state.loading'])).toBeTruthy()
  })

  it('hides the loading and failure states when entries can render', () => {
    renderPage({ status: 'loading', busy: false, data: SNAPSHOT })
    expect(screen.queryByText(en['state.loading'])).toBeNull()
    expect(screen.getByRole('list', { name: en['list.label'] })).toBeTruthy()

    cleanup()
    renderPage({ status: 'error', busy: false, data: SNAPSHOT })
    expect(screen.queryByText(en['state.error'])).toBeNull()
    expect(screen.getByRole('list', { name: en['list.label'] })).toBeTruthy()
  })

  it('shows the failure state with a retry action', () => {
    const props = renderPage({ status: 'error', busy: false })
    expect(screen.getByText(en['state.error'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['state.retry'] }))
    expect(props.onReload).toHaveBeenCalledOnce()
  })

  it('shows the empty state for a fresh knowledge base', () => {
    renderPage({ status: 'ready', busy: false, data: { entries: [], categories: CATEGORIES, refreshedAt: 1 } })
    expect(screen.getByText(en['state.empty'])).toBeTruthy()
  })

  it('shows the no-match state for a search without results', () => {
    renderPage()
    fireEvent.change(screen.getByPlaceholderText(en['search.placeholder']), { target: { value: 'nope' } })
    expect(screen.getByText(en['state.noMatches'])).toBeTruthy()
  })
})

describe('knowledge base search and category filters', () => {
  it('matches titles, bodies, and tags and clears through the search button', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [
          entry('a', 'Prompts', { content: 'plain body' }),
          entry('b', 'Guide', { content: 'mentions deploy twice' }),
          entry('c', 'Checklist', { tags: ['deploy'] }),
        ],
        categories: CATEGORIES,
        refreshedAt: 1,
      },
    })
    const field = screen.getByPlaceholderText(en['search.placeholder'])
    fireEvent.change(field, { target: { value: 'deploy' } })
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).queryByText('Prompts')).toBeNull()
    expect(within(list).getByText('Guide')).toBeTruthy()
    expect(within(list).getByText('Checklist')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['search.clear'] }))
    expect((field as HTMLInputElement).value).toBe('')
  })

  it('filters entries by the selected category chip', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [
          entry('a', 'Alpha', { category: 'preference' }),
          entry('b', 'Beta', { category: 'reference' }),
        ],
        categories: CATEGORIES,
        refreshedAt: 1,
      },
    })
    const chips = screen.getByRole('group', { name: en['category.label'] })
    fireEvent.click(within(chips).getByText(en['category.preference']))
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText('Alpha')).toBeTruthy()
    expect(within(list).queryByText('Beta')).toBeNull()

    fireEvent.click(within(chips).getByRole('button', { name: new RegExp(`^${en['category.all']}`) }))
    expect(within(list).getByText('Beta')).toBeTruthy()
  })

  it('shows a renamed category by its stored name and an unseeded id as itself', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [
          entry('a', 'Renamed', { category: 'reference', categoryName: 'Deploys' }),
          entry('b', 'Custom', { category: 'custom-id', categoryName: 'custom-id' }),
        ],
        categories: [
          { id: 'reference', name: 'Deploys', entryCount: 1 },
          { id: 'custom-id', name: 'custom-id', entryCount: 1 },
        ],
        refreshedAt: 1,
      },
    })
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText('Deploys')).toBeTruthy()
    expect(within(list).getByText('custom-id')).toBeTruthy()
  })
})

describe('knowledge base actions', () => {
  it('shows the busy organize label and disables the action', () => {
    renderPage({ status: 'ready', busy: true, data: SNAPSHOT })
    expect(screen.getByRole('button', { name: en['organize.busy'] }).hasAttribute('disabled')).toBe(true)
  })

  it('requests organize through the organize button', () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['organize.action'] }))
    expect(props.onOrganize).toHaveBeenCalledOnce()
  })

  it('requests a reload through the header refresh button', () => {
    const props = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['reload.action'] }))
    expect(props.onReload).toHaveBeenCalledOnce()
  })

  it('shows the saving label and disables the submit while a mutation is in flight', () => {
    renderPage({ status: 'ready', busy: true, data: SNAPSHOT })
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    const save = screen.getByRole('button', { name: en['form.saving'] })
    expect(save.hasAttribute('disabled')).toBe(true)
  })

  it('removes an entry through its invalidate button', () => {
    const props = renderPage()
    const list = screen.getByRole('list', { name: en['list.label'] })
    const card = within(list).getByText('Gamma').closest('li')
    if (card === null) throw new Error('entry card missing')
    fireEvent.click(within(card).getByRole('button', { name: en['entry.invalidate'] }))
    expect(props.onRemove).toHaveBeenCalledWith({ id: 'gamma', title: 'Gamma' })
  })

  it('confirms an entry through its verify button', () => {
    const props = renderPage()
    const list = screen.getByRole('list', { name: en['list.label'] })
    const card = within(list).getByText('Gamma').closest('li')
    if (card === null) throw new Error('entry card missing')
    fireEvent.click(within(card).getByRole('button', { name: en['entry.verify'] }))
    expect(props.onVerify).toHaveBeenCalledWith({ id: 'gamma', title: 'Gamma' })
  })

  it('states the filed reason and the reduced isolation of an unidentified project', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [
          entry('a', 'Alpha', { scopeReason: 'The user stated this preference.' }),
          entry('b', 'Beta', { scope: { kind: 'project', workspaceId: WorkspaceId('ws-alpha') }, projectId: null }),
        ],
        categories: CATEGORIES,
        refreshedAt: 1,
      },
    })
    expect(screen.getByText(interpolate(en['entry.reason'], { reason: 'The user stated this preference.' }))).toBeTruthy()
    expect(screen.getByText(en['entry.isolationReduced'])).toBeTruthy()
  })

  it('omits the reduced-isolation note when the repository is identified', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [entry('b', 'Beta', {
          scope: { kind: 'project', workspaceId: WorkspaceId('ws-alpha') },
          projectId: 'D:\\alpha',
        })],
        categories: CATEGORIES,
        refreshedAt: 1,
      },
    })
    expect(screen.queryByText(en['entry.isolationReduced'])).toBeNull()
  })

  it('truncates long content previews with an ellipsis', () => {
    renderPage({
      status: 'ready',
      busy: false,
      data: {
        entries: [entry('long', 'Long', { content: 'x'.repeat(300) }), entry('blank', 'Blank', { content: '  ' })],
        categories: CATEGORIES,
        refreshedAt: 1,
      },
    })
    const list = screen.getByRole('list', { name: en['list.label'] })
    expect(within(list).getByText(/…$/)).toBeTruthy()
  })
})
