/** Installed release version in General Settings for Web and Desktop. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './CurrentVersionRow.module.css'
import type { DesktopUpdatePresentation, DesktopUpdateView } from '../types.ts'

/** Desktop-only manual update entry exposed beside the installed version. */
export interface CurrentVersionRowInjected {
  /** Whether the host shell provides a checkable update source. */
  readonly desktop: boolean
  /** Starts the shell-owned manual update flow; during a running phase the shell reports current progress. */
  checkForUpdates(): void
  hooks: { desktopUpdate: ObservableSnapshot<DesktopUpdateView> }
}

type SettingsTranslate = PropsLocale<'settings'>['t']

/** Compact in-row status for each reported update phase; downloads carry the live percentage. */
function updateStatusLabel(state: DesktopUpdatePresentation, t: SettingsTranslate): string {
  const labels: Readonly<Record<DesktopUpdatePresentation['phase'], string>> = {
    idle: '',
    checking: t('desktop.update.checking'),
    available: state.mandatory === true
      ? t('desktop.update.mandatory')
      : t('desktop.update.versionDetail', { label: t('desktop.update.available'), version: state.version ?? '' }),
    downloading: t('general.updateDownloading', { percent: Math.round(state.percent ?? 0) }),
    verifying: t('desktop.update.verifying'),
    installing: t('desktop.update.installing'),
    ready: t('desktop.update.ready'),
    error: t('desktop.update.retry'),
  }
  return labels[state.phase]
}

/**
 * @param props - Runtime/locale framework props plus the injected Desktop update entry and status.
 * @returns The version row, with the update action and live phase status on Desktop.
 */
export function CurrentVersionRow({ t, desktop, checkForUpdates, useDesktopUpdate }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<CurrentVersionRowInjected>) {
  const version = process.env.DSH_CLIENT_VERSION
  if (version === undefined) return null
  const { presentation, failed } = useDesktopUpdate(value => value)
  const status = failed ? t('desktop.update.retry')
    : presentation === undefined ? '' : updateStatusLabel(presentation, t)
  return <div className={css.row}>
    <span>{t('general.currentVersion', { version })}</span>
    {desktop && <span className={css.actions}>
      {status !== '' && <span className={css.status} role="status">{status}</span>}
      <button type="button" className={css.check} onClick={checkForUpdates}>{t('general.checkUpdates')}</button>
    </span>}
  </div>
}
