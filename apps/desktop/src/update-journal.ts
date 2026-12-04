/** Per-process JSONL evidence outside the installation directory; no raw diagnostics or request data. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { readdir, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { DesktopUpdateState } from './ipc.ts'

/**
 * User and process milestones that connect update states across application restarts. Each quit path
 * names itself so a reader can tell which trigger ended the process without a free-text field.
 */
export type DesktopUpdateJournalAction = 'started' | 'workspace-ready' | 'workspace-failed'
  | 'check-requested' | 'download-requested' | 'install-confirmed' | 'quit-requested'
  | 'quit-source-welcome-closed' | 'quit-source-window-all-closed' | 'quit-source-single-instance-lost'
  | 'quit-source-session-ending' | 'quit-source-confirmation-skipped' | 'quit-source-installer-handoff'
  | 'quit-source-startup-failed' | 'quit-source-recovery-failed'
  | 'quit-confirmed' | 'quit-declined' | 'quit-confirmation-failed'
  | 'policy-login-opened' | 'policy-login-returned' | 'policy-login-cancelled' | 'policy-login-failed'

const ERROR_CODES = ['ETIMEDOUT', 'ENOSPC', 'ERR_INTERNET_DISCONNECTED', 'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED', 'ERR_NAME_NOT_RESOLVED', 'ERR_UPDATER_INVALID_SIGNATURE', 'ERR_UPDATER_CHECKSUM_MISMATCH'] as const

/** The exact generated file name syntax; pruning touches only files that match it. */
const JOURNAL_NAME = /^\d{13}-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.jsonl$/u

/** Process journals kept in the application logs directory, newest first by file name. */
export const DESKTOP_JOURNALS_RETAINED = 30

/** How a journal reacts to a storage failure. */
export interface DesktopUpdateJournalOptions {
  /**
   * Qualification evidence fails loudly so an incomplete run is never reported as traced. Left off, a
   * write failure is only reported to `console.error`: exit attribution must never block startup or shutdown.
   */
  readonly strict?: boolean
}

/**
 * Whitelist one update state for disk; neither error text nor unexpected object fields survive.
 * @param state Main-process-owned update state.
 * @returns Only phase, target version, integer progress, operation, and a fixed error classification.
 */
export function desktopUpdateJournalState(state: DesktopUpdateState): object {
  return {
    phase: state.phase,
    ...(state.version !== undefined ? { targetVersion: state.version } : {}),
    ...(state.phase === 'downloading' && state.percent !== undefined ? { percent: Math.floor(state.percent) } : {}),
    ...(state.phase === 'error' ? {
      failedOperation: state.failedOperation,
      errorCode: ERROR_CODES.find(code => state.message?.includes(code)) ?? 'UNCLASSIFIED',
    } : {}),
  }
}

/** Process-owned JSONL evidence; each append is synchronously flushed before the caller continues. */
export class DesktopUpdateJournal {
  readonly path: string
  private readonly strict: boolean
  private sequence = 0
  private previousState: string | undefined

  /**
   * @param directory Absolute evidence directory, retained across installs.
   * @param version Installed application version, not a version supplied by the feed.
   * @param options Storage-failure handling; strict only for a qualification directory.
   */
  constructor(directory: string, private readonly version: string, options: DesktopUpdateJournalOptions = {}) {
    if (!isAbsolute(directory)) throw new Error('desktop update journal: directory must be absolute')
    this.strict = options.strict ?? false
    mkdirSync(directory, { recursive: true })
    this.path = join(directory, `${Date.now()}-${randomUUID()}.jsonl`)
    writeFileSync(this.path, '', { flag: 'wx', mode: 0o600, flush: true })
    this.action('started')
  }

  /**
   * Append a fixed action.
   * @param action Update operation, quit path, or process milestone; no free-text fields are accepted.
   * @returns Nothing after the record has been flushed, or after a non-strict write failure was reported.
   */
  action(action: DesktopUpdateJournalAction): void { this.append({ event: action }) }

  /**
   * Retain state changes and integer progress increments without raw errors, URLs, or request data.
   * @param state Main-process-owned update state.
   * @returns Nothing after the changed state has been flushed; duplicate states add no record.
   */
  state(state: DesktopUpdateState): void {
    const fields = desktopUpdateJournalState(state)
    const encoded = JSON.stringify(fields)
    if (encoded === this.previousState) return
    this.append({ event: 'state', ...fields })
    this.previousState = encoded
  }

  private append(fields: object): void {
    const record = `${JSON.stringify({ schemaVersion: 1, sequence: this.sequence++,
      time: new Date().toISOString(), pid: process.pid, version: this.version, ...fields })}\n`
    if (this.strict) { appendFileSync(this.path, record, { flush: true }); return }
    try {
      appendFileSync(this.path, record, { flush: true })
    } catch (error) {
      console.error('dsh desktop: journal record could not be written; exit attribution may be incomplete', this.path, error)
    }
  }
}

/**
 * Delete the oldest process journals beyond `retained`, judged by file name order, and leave every
 * other file in the directory alone. Failure is reported to `console.error`; a missing directory is not a failure.
 * @param directory - the application logs directory.
 * @param retained - journals to keep.
 */
export async function pruneUpdateJournals(directory: string, retained = DESKTOP_JOURNALS_RETAINED): Promise<void> {
  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    console.error('dsh desktop: journal directory could not be listed', directory, error)
    return
  }
  const journals = names.filter(name => JOURNAL_NAME.test(name)).sort()
  const excess = journals.slice(0, Math.max(0, journals.length - retained))
  for (const name of excess) {
    try {
      await unlink(join(directory, name))
    } catch (error) {
      console.error('dsh desktop: stale journal could not be removed', join(directory, name), error)
    }
  }
}
