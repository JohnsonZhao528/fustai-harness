import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { DesktopUpdateJournal, DESKTOP_JOURNALS_RETAINED, desktopUpdateJournalState, pruneUpdateJournals } from '../src/update-journal.ts'

describe('desktop qualification update journal', () => {
  it('keeps both versions in separate files in the shared evidence directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-'))
    try {
      const old = new DesktopUpdateJournal(directory, '1.0.0-nightly.1')
      old.action('download-requested')
      old.state({ phase: 'downloading', version: '1.0.0-nightly.2', percent: 42.1 })
      old.state({ phase: 'downloading', version: '1.0.0-nightly.2', percent: 42.9 })
      old.state({ phase: 'error', version: '1.0.0-nightly.2', failedOperation: 'download', message: 'ETIMEDOUT private-data' })
      old.action('download-requested')
      old.state({ phase: 'ready', version: '1.0.0-nightly.2' })
      old.action('install-confirmed')
      old.action('quit-requested')
      const next = new DesktopUpdateJournal(directory, '1.0.0-nightly.2')
      next.action('workspace-ready')
      const first = (await readFile(old.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      const second = (await readFile(next.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(first.map(row => row.sequence)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      expect(first[3]).toMatchObject({ failedOperation: 'download', errorCode: 'ETIMEDOUT' })
      expect(second).toMatchObject([{ event: 'started', version: '1.0.0-nightly.2' }, { event: 'workspace-ready' }])
      expect(JSON.stringify(first)).not.toContain('private-data')
      expect(next.path).not.toBe(old.path)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('drops detailed errors and unexpected fields instead of trying to redact arbitrary text', () => {
    const state = { phase: 'error' as const, failedOperation: 'download' as const, version: '1.2.3',
      message: 'https://user:password@example.test/file?token=secret', technicalDetails: 'password', extra: 'secret' }
    expect(desktopUpdateJournalState(state)).toEqual({ phase: 'error', targetVersion: '1.2.3',
      failedOperation: 'download', errorCode: 'UNCLASSIFIED' })
    expect(desktopUpdateJournalState({ phase: 'idle' })).toEqual({ phase: 'idle' })
    expect(desktopUpdateJournalState({ phase: 'downloading' })).toEqual({ phase: 'downloading' })
    expect(desktopUpdateJournalState({ phase: 'error' })).toEqual({ phase: 'error', errorCode: 'UNCLASSIFIED' })
    expect(desktopUpdateJournalState({ phase: 'verifying', version: '1.2.3', percent: 100 })).toEqual({ phase: 'verifying', targetVersion: '1.2.3' })
  })

  it('refuses relative evidence paths and reports qualification storage failure', async () => {
    expect(() => new DesktopUpdateJournal('relative-logs', '1.0.0')).toThrow('must be absolute')
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-failure-'))
    try {
      const journal = new DesktopUpdateJournal(directory, '1.0.0', { strict: true })
      await rm(journal.path)
      await rm(directory, { recursive: true, force: true })
      expect(() => { journal.action('download-requested') }).toThrow()
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('names every quit path as its own event without adding a record field', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-quit-'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const journal = new DesktopUpdateJournal(directory, '1.0.0')
      const triggers = ['quit-source-welcome-closed', 'quit-source-window-all-closed', 'quit-source-single-instance-lost',
        'quit-source-session-ending', 'quit-source-confirmation-skipped', 'quit-source-installer-handoff',
        'quit-source-startup-failed', 'quit-source-recovery-failed', 'quit-confirmed', 'quit-declined',
        'quit-confirmation-failed', 'quit-requested'] as const
      for (const action of triggers) journal.action(action)
      const records = (await readFile(journal.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(records.map(row => row.event)).toEqual(['started', ...triggers])
      // The installed-update inspector rejects unknown fields, so attribution must stay inside the header.
      const fields = new Set(['schemaVersion', 'sequence', 'time', 'pid', 'version', 'event'])
      expect(records.every(row => Object.keys(row).every(key => fields.has(key)))).toBe(true)
      expect(errors).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('reports a failed product-directory write without interrupting the quit path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-blocked-'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const journal = new DesktopUpdateJournal(directory, '1.0.0')
      const path = journal.path
      await rm(directory, { recursive: true, force: true })
      expect(() => { journal.action('quit-confirmation-failed') }).not.toThrow()
      expect(errors).toHaveBeenCalledWith('dsh desktop: journal record could not be written; exit attribution may be incomplete',
        path, expect.anything())
    } finally {
      errors.mockRestore()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('prunes only the oldest journals and leaves other files alone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-update-journal-prune-'))
    try {
      const names = Array.from({ length: DESKTOP_JOURNALS_RETAINED + 3 },
        (_, index) => `${String(1700000000000 + index)}-${randomUUID()}.jsonl`)
      for (const name of names) await writeFile(join(directory, name), '')
      const foreign = ['desktop-journal.jsonl', '1700000000000-not-a-uuid.jsonl', 'crash-2026-09-01T00-00-00-000Z-main.log']
      for (const name of foreign) await writeFile(join(directory, name), '')
      await pruneUpdateJournals(directory)
      expect((await readdir(directory)).sort()).toEqual([...names.slice(3), ...foreign].sort())
      await pruneUpdateJournals(directory, 1)
      const remaining = await readdir(directory)
      expect(remaining.filter(name => /^\d{13}-[0-9a-f-]{36}\.jsonl$/u.test(name))).toEqual([names[names.length - 1]])
      expect(remaining).toEqual(expect.arrayContaining(foreign))
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('treats a missing journal directory as nothing to prune', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await pruneUpdateJournals(join(await mkdtemp(join(tmpdir(), 'dsh-update-journal-absent-')), 'absent'))
      expect(errors).not.toHaveBeenCalled()
    } finally { errors.mockRestore() }
  })
})
