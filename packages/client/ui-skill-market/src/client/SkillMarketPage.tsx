/** Skills market page: indexes, catalog rows, and install state. */
import { useMemo, useState } from 'react'
import clsx from 'clsx'
import {
  Button, IconCloseOutlineRegular, IconDownloadOutlineRegular, IconPluginPinwheelOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SkillMarketCategory, SkillMarketEntry } from '@deepseek-ai/dsh-skill-market/types'
import type { MarketNotice, MarketView, SkillMarketInjected } from './market-store.ts'
import type { SkillMarketKey } from './locales.ts'
import css from './SkillMarketPage.module.css'

const CATEGORIES: readonly SkillMarketCategory[] = [
  'writing', 'coding', 'data', 'office', 'marketing', 'design', 'research', 'life', 'other',
]

/** Root-scoped market props derived from the framework and injected actions. */
export type SkillMarketPageProps = PropsRuntime<'main'>
  & InjectFace<SkillMarketInjected>
  & PropsLocale<'skills.market'>

/** Translation function of this page's dictionary namespace. */
type Translate = SkillMarketPageProps['t']

/**
 * Render index sources, catalog rows, and the mutations each row offers.
 * @param props - framework state, localized copy, and market actions.
 * @returns the searchable skills market page.
 */
export function SkillMarketPage(props: SkillMarketPageProps) {
  const { useMarket, t } = props
  const view = useMarket(snapshot => snapshot)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<SkillMarketCategory | 'all'>('all')
  const [tab, setTab] = useState<'available' | 'installed'>('available')
  const [indexUrl, setIndexUrl] = useState('')
  const { data, status } = view
  const entries = data?.entries ?? []
  const present = useMemo(
    () => CATEGORIES.filter(value => entries.some(entry => entry.category === value)),
    [entries],
  )
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase()
    return entries.filter(entry => (
      (category === 'all' || entry.category === category)
      && (query === ''
        || entry.name.toLowerCase().includes(query)
        || entry.title.toLowerCase().includes(query)
        || entry.description.toLowerCase().includes(query)
        || entry.tags.some(tag => tag.toLowerCase().includes(query)))
    )).toSorted((left, right) => left.title.localeCompare(right.title))
  }, [entries, search, category])
  const installedRows = rows.filter(entry => entry.installedVersion !== undefined)
  const availableRows = rows.filter(entry => entry.installedVersion === undefined)
  const activeRows = tab === 'installed' ? installedRows : availableRows
  const activeTitle = tab === 'installed' ? t('installed.title') : t('available.title')

  const emptyKey: SkillMarketKey = entries.length === 0 ? 'state.empty' : 'state.noMatches'

  return (
    <section className={css.page} aria-label={t('title')} data-testid="skill-market-page">
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading}>
            <h1>{t('title')}</h1>
            <Button
              variant="outline"
              size="sm"
              icon={<IconRefreshOutlineRegular size={13} />}
              disabled={status === 'loading'}
              onClick={() => { void props.onRefresh() }}
            >
              {status === 'loading' ? t('refresh.pending') : t('refresh.action')}
            </Button>
          </header>
          <p className={css.subtitle}>{t('subtitle')}</p>

          <section className={css.section} aria-label={t('sources.title')}>
            <h2 className={css.sectionTitle}>{t('sources.title')}</h2>
            {(data?.sources.length ?? 0) === 0
              ? <p className={css.muted}>{t('sources.empty')}</p>
              : <ul className={css.sourceList}>
                {data?.sources.map(source => (
                  <li key={source.url} className={css.sourceRow}>
                    <span className={css.sourceUrl} title={source.url}>{source.url}</span>
                    {source.error !== undefined && <span className={css.sourceError} role="alert">
                      {t('sources.failed')}: {source.error}
                    </span>}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t('sources.removeLabel', { url: source.url })}
                      disabled={view.busyIndex}
                      onClick={() => { void props.onRemoveIndex(source.url) }}
                    >
                      {t('sources.remove')}
                    </Button>
                  </li>
                ))}
              </ul>}
            <form
              className={css.indexForm}
              onSubmit={(event) => {
                event.preventDefault()
                const url = indexUrl.trim()
                if (url === '') return
                void props.onAddIndex(url).then(() => { setIndexUrl('') })
              }}
            >
              <Input
                type="url"
                aria-label={t('sources.title')}
                placeholder={t('sources.placeholder')}
                value={indexUrl}
                disabled={view.busyIndex}
                onChange={(event) => { setIndexUrl(event.target.value) }}
              />
              <Button type="submit" variant="outline" size="sm" disabled={view.busyIndex || indexUrl.trim() === ''}>
                {view.busyIndex ? t('sources.adding') : t('sources.add')}
              </Button>
            </form>
          </section>

          {view.notice !== undefined && <Notice notice={view.notice} onDismiss={props.onDismissNotice} t={t} />}

          <div className={css.filters} role="group" aria-label={t('filter.all')}>
            <FilterChip active={category === 'all'} label={t('filter.all')} onClick={() => { setCategory('all') }} />
            {present.map(value => (
              <FilterChip
                key={value}
                active={category === value}
                label={t(`category.${value}`)}
                onClick={() => { setCategory(value) }}
              />
            ))}
          </div>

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

          <Feedback view={view} onRetry={props.onRetry} t={t} />

          {status === 'ready' && rows.length === 0 && <div className={css.empty} role="status">
            <IconPluginPinwheelOutlineRegular size={24} className={css.emptyGlyph} />
            <p>{t(emptyKey)}</p>
          </div>}

          {rows.length > 0 && <>
            <div className={css.tabs} role="tablist" aria-label={t('tabs.label')}>
              <TabButton active={tab === 'available'} label={t('available.title')} onClick={() => { setTab('available') }} />
              <TabButton active={tab === 'installed'} label={t('installed.title')} onClick={() => { setTab('installed') }} />
            </div>
            <div role="tabpanel" aria-label={activeTitle}>
              {activeRows.length === 0
                ? <p className={css.muted} role="status">
                  {tab === 'installed' ? t('installed.empty') : t('available.empty')}
                </p>
                : <ul className={css.list} aria-label={t('list.label')} aria-busy={status === 'loading'}>
                  {activeRows.map(entry => (
                    <SkillRow
                      key={entry.name}
                      entry={entry}
                      pending={view.pending.includes(entry.name)}
                      props={props}
                      t={t}
                    />
                  ))}
                </ul>}
            </div>
          </>}
        </div>
      </div>
    </section>
  )
}

/**
 * Render one catalog row with the mutations its install state allows.
 * @param props - row entry, in-flight state, page actions, and localized copy.
 * @returns the skill row.
 */
function SkillRow({ entry, pending, props, t }: {
  readonly entry: SkillMarketEntry
  readonly pending: boolean
  readonly props: SkillMarketPageProps
  readonly t: Translate
}) {
  const installed = entry.installedVersion !== undefined
  const disabled = installed && entry.enabled === false
  return (
    <li className={css.row}>
      <div className={css.rowBody}>
        <div className={css.rowTitle}>
          <h3>{entry.title}</h3>
          <span className={css.version}>{entry.version}</span>
          {entry.updateAvailable && <span className={css.badge}>{t('entry.updateAvailable', { version: entry.version })}</span>}
        </div>
        <p className={css.description}>{entry.description}</p>
        <div className={css.meta}>
          <span className={css.categoryTag}>{t(`category.${entry.category}`)}</span>
          <span>{t('entry.license', { license: entry.license })}</span>
          {entry.author !== undefined && <span>{t('entry.author', { author: entry.author })}</span>}
          {entry.bytes !== undefined && <span>{t('entry.size', { size: formatBytes(entry.bytes) })}</span>}
          {installed && <span className={disabled ? css.stateOff : css.stateOn}>
            {disabled
              ? t('entry.disabled', { version: entry.installedVersion ?? '' })
              : t('entry.installed', { version: entry.installedVersion ?? '' })}
          </span>}
        </div>
      </div>
      <div className={css.rowActions}>
        {!installed && <Button
          variant="primary"
          size="sm"
          icon={<IconDownloadOutlineRegular size={13} />}
          disabled={pending}
          onClick={() => { void props.onInstall(entry.name) }}
        >
          {pending ? t('entry.installing') : t('entry.install')}
        </Button>}
        {entry.updateAvailable && <Button
          variant="primary"
          size="sm"
          disabled={pending}
          onClick={() => { void props.onInstall(entry.name) }}
        >
          {pending ? t('entry.installing') : t('entry.update', { version: entry.version })}
        </Button>}
        {installed && <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => { void props.onSetEnabled(entry.name, disabled) }}
        >
          {disabled ? t('entry.enable') : t('entry.disable')}
        </Button>}
        {installed && <Button variant="ghost" size="sm" disabled={pending} onClick={() => { void props.onRemove(entry.name) }}>
          {t('entry.remove')}
        </Button>}
      </div>
    </li>
  )
}

/**
 * Render the loading and failure states over an empty list.
 * @param props - market state, retry action, and localized copy.
 * @returns the feedback row, or nothing when rows can render.
 */
function Feedback({ view, onRetry, t }: {
  readonly view: MarketView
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
 * Render the latest mutation outcome.
 * @param props - notice, dismissal action, and localized copy.
 * @returns the notice banner.
 */
function Notice({ notice, onDismiss, t }: {
  readonly notice: MarketNotice
  readonly onDismiss: () => void
  readonly t: Translate
}) {
  const text = notice.kind === 'error' ? notice.text : t(`notice.${notice.action}`, { target: notice.target })
  return (
    <div className={clsx(css.notice, notice.kind === 'error' ? css.noticeError : css.noticeSuccess)}
      role={notice.kind === 'error' ? 'alert' : 'status'}>
      <span>{text}</span>
      <Button size="sm" aria-label={t('dismiss')} onClick={onDismiss}>
        <IconCloseOutlineRegular />
      </Button>
    </div>
  )
}

/**
 * Render one market view tab.
 * @param props - selected state, label, and selection action.
 * @returns the tab button.
 */
function TabButton({ active, label, onClick }: {
  readonly active: boolean
  readonly label: string
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={clsx(css.tab, active && css.tabActive)}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

/**
 * Render one category filter chip.
 * @param props - selected state, label, and selection action.
 * @returns the filter button.
 */
function FilterChip({ active, label, onClick }: {
  readonly active: boolean
  readonly label: string
  readonly onClick: () => void
}) {
  return (
    <button type="button" className={clsx(css.chip, active && css.chipActive)} aria-pressed={active} onClick={onClick}>
      {label}
    </button>
  )
}

/**
 * @param bytes - declared package size.
 * @returns a short human size.
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kilo = bytes / 1024
  if (kilo < 1024) return `${kilo.toFixed(kilo < 10 ? 1 : 0)} KB`
  return `${(kilo / 1024).toFixed(1)} MB`
}
