/** Knowledge page: searchable entries plus an inline create/edit form. */
import { useMemo, useState } from 'react'
import clsx from 'clsx'
import {
  Button, IconCloseOutlineRegular, IconDatabaseOutlineRegular, IconPlusOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSparkleMedium, Input,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import {
  DEFAULT_KNOWLEDGE_BASE_CATEGORY,
  isSeededKnowledgeBaseCategory,
} from '@deepseek-ai/dsh-knowledge-base/categories'
import type {
  KnowledgeBaseEntry, KnowledgeBaseScopeInput,
} from '@deepseek-ai/dsh-knowledge-base/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { KnowledgeInjected, KnowledgeNotice, KnowledgeView } from './knowledge-store.ts'
import type { KnowledgeBaseKey } from './locales.ts'
import css from './KnowledgeBasePage.module.css'

/** Root-scoped knowledge props derived from the framework and injected actions. */
export type KnowledgeBasePageProps = PropsRuntime<'main'>
  & InjectFace<KnowledgeInjected>
  & PropsLocale<'knowledge.base'>

/** Translation function of this page's dictionary namespace. */
type Translate = KnowledgeBasePageProps['t']

/** Scope filter selection: everything, user-level only, or one project. */
type ScopeFilter = 'all' | 'user' | WorkspaceId

/**
 * Name a category for display. The six ids fixed in source keep their
 * translated labels until the user renames them; every other category shows
 * the name the store holds.
 * @param id - Category id.
 * @param name - Display name recorded for that category.
 * @param t - Page dictionary.
 * @returns The copy the page renders.
 */
function categoryLabel(id: string, name: string, t: Translate): string {
  return name === id && isSeededKnowledgeBaseCategory(id) ? t(`category.${id}`) : name
}

/** Form state for a new or edited entry. */
interface Draft {
  /** Entry being edited; absent while creating. */
  readonly id?: string
  /** Title field. */
  readonly title: string
  /** Body field. */
  readonly content: string
  /** Comma-separated tag field. */
  readonly tags: string
  /** Selected category id. */
  readonly category: string
  /** Selected visibility scope. */
  readonly scope: KnowledgeBaseScopeInput
}

/**
 * Render the searchable knowledge list and its inline editor.
 * @param props - framework state, localized copy, and knowledge actions.
 * @returns the knowledge page.
 */
export function KnowledgeBasePage(props: KnowledgeBasePageProps) {
  const { useKnowledge, useWorkspaces, t } = props
  const view = useKnowledge(snapshot => snapshot)
  const workspaces = useWorkspaces(snapshot => snapshot)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<string>('all')
  const [scope, setScope] = useState<ScopeFilter>('all')
  const [draft, setDraft] = useState<Draft>()
  const entries = useMemo(
    () => view.data?.entries ?? [],
    [view.data],
  )
  const categories = useMemo(
    () => view.data?.categories ?? [],
    [view.data],
  )
  const workspaceName = (workspaceId: WorkspaceId): string => {
    const workspace = workspaces.items.find(workspace => workspace.workspaceId === workspaceId)
    return workspace === undefined
      ? workspaceId
      : workspaceDisplayTitle(workspace.title, t('workspace.defaultName'))
  }
  const scoped = useMemo(() => entries.filter((entry) => {
    if (scope === 'user') return entry.scope.kind === 'user'
    if (scope !== 'all' && (entry.scope.kind !== 'project' || entry.scope.workspaceId !== scope)) return false
    return true
  }), [entries, scope])
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of scoped) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
    return counts
  }, [scoped])
  const rows = useMemo(() => {
    const byCategory = category === 'all' ? scoped : scoped.filter(entry => entry.category === category)
    const query = search.trim().toLowerCase()
    if (query === '') return byCategory
    return byCategory.filter(entry => entry.title.toLowerCase().includes(query)
      || entry.content.toLowerCase().includes(query)
      || entry.tags.some(tag => tag.toLowerCase().includes(query)))
  }, [scoped, search, category])

  const startCreate = (): void => {
    setDraft({
      title: '', content: '', tags: '', category: DEFAULT_KNOWLEDGE_BASE_CATEGORY, scope: { kind: 'user' },
    })
  }
  const startEdit = (entry: KnowledgeBaseEntry): void => {
    setDraft({
      id: entry.id,
      title: entry.title,
      content: entry.content,
      tags: entry.tags.join(', '),
      category: entry.category,
      scope: entry.scope,
    })
  }
  const save = async (current: Draft): Promise<void> => {
    const fields = {
      title: current.title,
      content: current.content,
      tags: current.tags.split(',').map(tag => tag.trim()).filter(tag => tag !== ''),
      category: current.category,
      scope: current.scope,
    }
    const saved = current.id === undefined
      ? await props.onCreate(fields)
      : await props.onUpdate(current.id, fields)
    setDraft(saved ? undefined : current)
  }

  const emptyKey: KnowledgeBaseKey = entries.length === 0 ? 'state.empty' : 'state.noMatches'

  return (
    <section className={css.page} aria-label={t('title')} data-testid="knowledge-base-page">
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading}>
            <h1>{t('title')}</h1>
            <div className={css.headingActions}>
              <Button
                variant="outline"
                size="sm"
                icon={<IconSparkleMedium size={13} />}
                disabled={view.busy || view.status === 'loading'}
                onClick={() => { void props.onOrganize() }}
              >
                {view.busy ? t('organize.busy') : t('organize.action')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={<IconRefreshOutlineRegular size={13} />}
                disabled={view.status === 'loading'}
                onClick={() => { void props.onReload() }}
              >
                {t('reload.action')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<IconPlusOutlineRegular size={13} />}
                disabled={draft !== undefined}
                onClick={startCreate}
              >
                {t('new.action')}
              </Button>
            </div>
          </header>
          <p className={css.subtitle}>{t('subtitle')}</p>
          <p className={css.hint}>{t('organize.hint')}</p>

          {view.notice !== undefined && <Notice
            notice={view.notice}
            busy={view.busy}
            onDismiss={props.onDismissNotice}
            onCapture={props.onCapture}
            t={t}
          />}

          {draft !== undefined && <form
            className={css.editor}
            onSubmit={(event) => {
              event.preventDefault()
              void save(draft)
            }}
          >
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('form.category.label')}</span>
              <select
                className={css.select}
                value={draft.category}
                disabled={view.busy}
                onChange={(event) => {
                  setDraft({ ...draft, category: event.target.value })
                }}
              >
                {categories.map(record => (
                  <option key={record.id} value={record.id}>{categoryLabel(record.id, record.name, t)}</option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('form.scope.label')}</span>
              <select
                className={css.select}
                value={draft.scope.kind === 'user' ? 'user' : draft.scope.workspaceId}
                disabled={view.busy}
                onChange={(event) => {
                  setDraft({
                    ...draft,
                    scope: event.target.value === 'user'
                      ? { kind: 'user' }
                      : { kind: 'project', workspaceId: event.target.value },
                  })
                }}
              >
                <option value="user">{t('scope.user')}</option>
                {workspaces.items.map(workspace => (
                  <option
                    key={workspace.workspaceId}
                    value={workspace.workspaceId}
                  >
                    {workspaceDisplayTitle(workspace.title, t('workspace.defaultName'))}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('form.title.label')}</span>
              <Input
                value={draft.title}
                placeholder={t('form.title.placeholder')}
                disabled={view.busy}
                onChange={(event) => { setDraft({ ...draft, title: event.target.value }) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('form.content.label')}</span>
              <textarea
                className={css.textarea}
                value={draft.content}
                placeholder={t('form.content.placeholder')}
                disabled={view.busy}
                rows={8}
                onChange={(event) => { setDraft({ ...draft, content: event.target.value }) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('form.tags.label')}</span>
              <Input
                value={draft.tags}
                placeholder={t('form.tags.placeholder')}
                disabled={view.busy}
                onChange={(event) => { setDraft({ ...draft, tags: event.target.value }) }}
              />
            </label>
            <div className={css.editorActions}>
              <Button type="button" variant="ghost" size="sm" disabled={view.busy} onClick={() => { setDraft(undefined) }}>
                {t('form.cancel')}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={view.busy || draft.title.trim() === ''}>
                {view.busy ? t('form.saving') : t('form.save')}
              </Button>
            </div>
          </form>}

          <div className={css.searchField}>
            <Input
              type="search"
              icon={<IconSearchOutlineRegular />}
              aria-label={t('search.label')}
              placeholder={t('search.placeholder')}
              value={search}
              onChange={(event) => { setSearch(event.target.value) }}
            />
            {search !== '' && <Button size="sm" aria-label={t('search.clear')} onClick={() => { setSearch('') }}>
              <IconCloseOutlineRegular />
            </Button>}
          </div>

          <div className={css.scopes} role="group" aria-label={t('scope.label')}>
            <button
              type="button"
              className={clsx(css.chip, scope === 'all' && css.chipActive)}
              aria-pressed={scope === 'all'}
              onClick={() => { setScope('all'); setCategory('all') }}
            >
              {t('scope.all')}
            </button>
            <button
              type="button"
              className={clsx(css.chip, scope === 'user' && css.chipActive)}
              aria-pressed={scope === 'user'}
              onClick={() => { setScope('user'); setCategory('all') }}
            >
              {t('scope.user')}
            </button>
            {workspaces.items.map((workspace) => {
              const title = workspaceDisplayTitle(workspace.title, t('workspace.defaultName'))
              return (
                <button
                  key={workspace.workspaceId}
                  type="button"
                  className={clsx(css.chip, scope === workspace.workspaceId && css.chipActive)}
                  aria-pressed={scope === workspace.workspaceId}
                  aria-label={t('scope.project', { name: title })}
                  onClick={() => { setScope(workspace.workspaceId); setCategory('all') }}
                >
                  {title}
                </button>
              )
            })}
          </div>

          <div className={css.categories} role="group" aria-label={t('category.label')}>
            <button
              type="button"
              className={clsx(css.chip, category === 'all' && css.chipActive)}
              aria-pressed={category === 'all'}
              onClick={() => { setCategory('all') }}
            >
              {t('category.all')}
              <span className={css.chipCount}>{scoped.length}</span>
            </button>
            {categories.filter(record => (categoryCounts.get(record.id) ?? 0) > 0).map(record => (
              <button
                key={record.id}
                type="button"
                className={clsx(css.chip, category === record.id && css.chipActive)}
                aria-pressed={category === record.id}
                onClick={() => { setCategory(record.id) }}
              >
                {categoryLabel(record.id, record.name, t)}
                <span className={css.chipCount}>{categoryCounts.get(record.id)}</span>
              </button>
            ))}
          </div>

          <Feedback view={view} onRetry={props.onReload} t={t} />

          {view.status === 'ready' && rows.length === 0 && <div className={css.empty} role="status">
            <IconDatabaseOutlineRegular size={24} className={css.emptyGlyph} />
            <p>{t(emptyKey)}</p>
          </div>}

          {rows.length > 0 && <ul className={css.list} aria-label={t('list.label')} aria-busy={view.status === 'loading'}>
            {rows.map(entry => <EntryCard
              key={entry.id}
              entry={entry}
              busy={view.busy}
              workspaceName={workspaceName}
              onEdit={() => { startEdit(entry) }}
              onVerify={() => { void props.onVerify({ id: entry.id, title: entry.title }) }}
              onInvalidate={() => { void props.onRemove({ id: entry.id, title: entry.title }) }}
              t={t}
            />)}
          </ul>}
        </div>
      </div>
    </section>
  )
}

/**
 * Render one entry card with preview, tags, and row actions.
 * @param props - entry, busy state, workspace naming, actions, and localized copy.
 * @returns the entry card.
 */
function EntryCard({ entry, busy, workspaceName, onEdit, onVerify, onInvalidate, t }: {
  readonly entry: KnowledgeBaseEntry
  readonly busy: boolean
  readonly workspaceName: (workspaceId: WorkspaceId) => string
  readonly onEdit: () => void
  readonly onVerify: () => void
  readonly onInvalidate: () => void
  readonly t: Translate
}) {
  const preview = entry.content.trim().slice(0, 260)
  return (
    <li className={css.card}>
      <div className={css.cardBody}>
        <h3>{entry.title}</h3>
        {preview !== '' && <p className={css.preview}>{preview}{entry.content.trim().length > 260 ? '…' : ''}</p>}
        <div className={css.meta}>
          <span className={css.scope}>
            {entry.scope.kind === 'user'
              ? t('entry.scope.user')
              : t('entry.scope.project', { name: workspaceName(entry.scope.workspaceId) })}
          </span>
          <span className={css.category}>{categoryLabel(entry.category, entry.categoryName, t)}</span>
          {entry.tags.map(tag => <span key={tag} className={css.tag}>{tag}</span>)}
          <span>{t('entry.updated', { time: new Date(entry.updatedAt).toLocaleString() })}</span>
        </div>
        {entry.scopeReason !== null && <p className={css.muted}>{t('entry.reason', { reason: entry.scopeReason })}</p>}
        {entry.scope.kind === 'project' && entry.projectId === null
          && <p className={css.muted}>{t('entry.isolationReduced')}</p>}
      </div>
      <div className={css.cardActions}>
        <Button variant="outline" size="sm" disabled={busy} onClick={onEdit}>{t('entry.edit')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onVerify}>{t('entry.verify')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onInvalidate}>{t('entry.invalidate')}</Button>
      </div>
    </li>
  )
}

/**
 * Render the loading and failure states over an empty list.
 * @param props - knowledge state, retry action, and localized copy.
 * @returns the feedback row, or nothing when entries can render.
 */
function Feedback({ view, onRetry, t }: {
  readonly view: KnowledgeView
  readonly onRetry: () => Promise<void>
  readonly t: Translate
}) {
  if (view.status === 'loading' && view.data === undefined) return <p className={css.muted} role="status">{t('state.loading')}</p>
  if (view.status === 'error' && view.data === undefined) return <div className={css.failure} role="alert">
    <span>{t('state.error')}</span>
    <Button variant="outline" size="sm" onClick={() => { void onRetry() }}>{t('state.retry')}</Button>
  </div>
  return null
}

/**
 * Render the latest mutation outcome, including the conversations an organize
 * pass skipped so one can be captured on demand.
 * @param props - notice, busy state, dismissal and retry actions, and localized copy.
 * @returns the notice banner.
 */
function Notice({ notice, busy, onDismiss, onCapture, t }: {
  readonly notice: KnowledgeNotice
  readonly busy: boolean
  readonly onDismiss: () => void
  readonly onCapture: (skip: { readonly sessionId: string; readonly title: string }) => Promise<void>
  readonly t: Translate
}) {
  const text = notice.kind === 'error'
    ? notice.text
    : notice.action === 'organized'
      ? t('notice.organized', {
        scanned: notice.organized.scanned,
        imported: notice.organized.imported,
        entriesCreated: notice.organized.entriesCreated,
        reclassified: notice.organized.reclassified,
        categorized: notice.organized.categorized,
        tagsNormalized: notice.organized.tagsNormalized,
        duplicatesRemoved: notice.organized.duplicatesRemoved,
        deferred: notice.organized.deferred,
        degraded: notice.organized.degraded,
      })
      : t(`notice.${notice.action}`, { target: notice.target })
  const skipped = notice.kind === 'success' && notice.action === 'organized' ? notice.organized.skipped : []
  return (
    <div className={clsx(css.notice, notice.kind === 'error' ? css.noticeError : css.noticeSuccess)}
      role={notice.kind === 'error' ? 'alert' : 'status'}>
      <div className={css.noticeBody}>
        <span>{text}</span>
        {skipped.length > 0 && <ul className={css.skipped} aria-label={t('skipped.label')}>
          {skipped.map(skip => <li key={skip.sessionId} className={css.skippedItem}>
            <span className={css.skippedTitle}>{skip.title === '' ? t('skipped.untitled') : skip.title}</span>
            <span className={css.skippedReason}>{skip.reason}</span>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void onCapture(skip) }}>
              {t('skipped.action')}
            </Button>
          </li>)}
        </ul>}
      </div>
      <Button size="sm" aria-label={t('dismiss')} onClick={onDismiss}>
        <IconCloseOutlineRegular />
      </Button>
    </div>
  )
}
