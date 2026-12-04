import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { linkOrCopyExclusive, withFileLock, writeFileAtomic } from '../src/index.ts'

const state = vi.hoisted(() => ({
  afterClaim: undefined as ((claim: string) => Promise<void>) | undefined,
  claimFailure: undefined as string | undefined,
  claimRemovalFails: false,
  leaseWriteFailures: 0,
  lockRemovalFails: false,
  lockPermissionFailures: 0,
  releaseLockBeforeProbe: false,
  renameAttempts: 0,
  renameFailures: [] as string[],
  linkFailure: undefined as string | undefined,
  probeFailure: undefined as string | undefined,
  probeFailureSuffix: '.probe-failure',
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: (async (...args: Parameters<typeof actual.rename>) => {
      state.renameAttempts += 1
      const code = state.renameFailures.shift()
      if (code !== undefined) {
        if (code === 'NO_CODE') throw new Error('injected rename failure without a code')
        throw Object.assign(new Error(`${code}: injected rename failure`), { code })
      }
      return actual.rename(...args)
    }),
    link: (async (...args: Parameters<typeof actual.link>) => {
      const code = state.linkFailure
      if (code === undefined) return actual.link(...args)
      if (code === 'NO_CODE') throw new Error('injected link failure without a code')
      throw Object.assign(new Error(`${code}: injected link failure`), { code })
    }),
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      const code = state.probeFailure
      if (code !== undefined && String(args[0]).endsWith(state.probeFailureSuffix)) {
        throw Object.assign(new Error(`${code}: injected target probe failure`), { code })
      }
      return actual.lstat(...args)
    }) as typeof actual.lstat,
    rm: (async (...args: Parameters<typeof actual.rm>) => {
      if (state.claimRemovalFails && String(args[0]).includes('.lock.takeover-')) {
        throw Object.assign(new Error('EBUSY: injected claim removal failure'), { code: 'EBUSY' })
      }
      if (state.lockRemovalFails && String(args[0]).endsWith('.lock')) {
        throw Object.assign(new Error('EBUSY: injected lock removal failure'), { code: 'EBUSY' })
      }
      return actual.rm(...args)
    }),
    writeFile: (async (path: unknown, ...rest: never[]) => {
      if (String(path).includes('.lock.takeover-')) {
        if (state.claimFailure !== undefined) {
          throw Object.assign(new Error(`${state.claimFailure}: injected claim failure`), { code: state.claimFailure })
        }
        await (actual.writeFile as (path: unknown, ...args: never[]) => Promise<void>)(path, ...rest)
        await state.afterClaim?.(String(path))
        return
      }
      if (state.leaseWriteFailures > 0 && String(path).endsWith('.lock.lease')) {
        state.leaseWriteFailures -= 1
        throw Object.assign(new Error('EIO: injected lease failure'), { code: 'EIO' })
      }
      if (state.lockPermissionFailures > 0 && String(path).endsWith('.lock')) {
        state.lockPermissionFailures -= 1
        if (state.releaseLockBeforeProbe) await actual.rm(String(path))
        throw Object.assign(new Error('EPERM: injected exclusive-create failure'), { code: 'EPERM' })
      }
      return (actual.writeFile as (path: unknown, ...args: never[]) => Promise<void>)(path, ...rest)
    }) as typeof actual.writeFile,
  }
})

const scratchDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  state.afterClaim = undefined
  state.claimFailure = undefined
  state.claimRemovalFails = false
  state.leaseWriteFailures = 0
  state.lockRemovalFails = false
  state.lockPermissionFailures = 0
  state.releaseLockBeforeProbe = false
  state.renameAttempts = 0
  state.renameFailures.length = 0
  state.linkFailure = undefined
  state.probeFailure = undefined
  await Promise.all(scratchDirs.splice(0).map(dir => rm(dir, {
    force: true,
    maxRetries: 10,
    recursive: true,
    retryDelay: 20,
  })))
})

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-atomic-write-'))
  scratchDirs.push(dir)
  return dir
}

/**
 * A PID the probe reports as absent. A real exited PID can be reissued while
 * the test runs, which Windows does almost at once.
 */
const EXITED_PID = 2_000_000_000

/** Make the signal probe report `pids` as absent, `responses` times each when given. */
function probeExited(pids: readonly number[] = [EXITED_PID], responses = Infinity): void {
  const kill = process.kill.bind(process)
  let remaining = responses
  vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (!pids.includes(target)) return kill(target, signal)
    if (remaining <= 0) return true
    remaining -= 1
    throw Object.assign(new Error('ESRCH: injected'), { code: 'ESRCH' })
  })
}

/** The lock record a holder writes. */
function record(pid: number): string {
  return `${String(pid)}\n`
}

/** One lease stamp: the renewing PID and the time it wrote it. */
function lease(pid: number, renewedAt: number): string {
  return `${String(pid)} ${String(renewedAt)}\n`
}

/** A renewal past the protocol's stale window, so its lock is recoverable while its PID stays taken. */
const STALE_WINDOW_MS = 1_500

/** Read the renewal stamp this process last wrote beside `target`. */
async function leaseStamp(target: string): Promise<number> {
  return Number(/ (\d+)\n$/.exec(await readFile(`${target}.lock.lease`, 'utf8'))?.[1])
}

/** Resolve once the lockfile exists, so contention is measured against a held lock. */
async function waitForLock(lockPath: string): Promise<void> {
  for (;;) {
    try {
      await stat(lockPath)
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }
}

describe('writeFileAtomic', () => {
  it('preserves non-UTF-8 binary content during atomic replacement', async () => {
    const path = join(await scratch(), 'native-helper')
    const bytes = new Uint8Array([0, 255, 128, 0xcf, 0xfa, 0xed, 0xfe])
    await writeFileAtomic(path, bytes, { mode: 0o700 })
    expect(await readFile(path)).toEqual(Buffer.from(bytes))
  })

  it('creates the file and its parents with exactly the stated mode', async () => {
    const dir = await scratch()
    const target = join(dir, 'nested', 'deep', 'doc.yaml')
    await writeFileAtomic(target, 'a: 1\n', { dirMode: 0o700, mode: 0o600 })
    expect(await readFile(target, 'utf8')).toBe('a: 1\n')
    if (process.platform !== 'win32') {
      expect((await stat(dirname(target))).mode & 0o777).toBe(0o700)
      expect((await stat(target)).mode & 0o777).toBe(0o600)
    }
  })

  it('replaces existing content and narrows a wider-permission file to the stated mode', async () => {
    const dir = await scratch()
    const target = join(dir, 'doc.yaml')
    await writeFile(target, 'old', { mode: 0o644 })
    await writeFileAtomic(target, 'new', { mode: 0o600 })
    expect(await readFile(target, 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect((await stat(target)).mode & 0o777).toBe(0o600)
  })

  it('replaces a symlinked target itself without writing through to the referent', async () => {
    const dir = await scratch()
    const victim = join(dir, 'victim')
    await writeFile(victim, 'victim-content')
    const target = join(dir, 'doc.yaml')
    await symlink(victim, target)
    await writeFileAtomic(target, 'replaced', { mode: 0o600 })
    expect((await lstat(target)).isSymbolicLink()).toBe(false)
    expect(await readFile(target, 'utf8')).toBe('replaced')
    expect(await readFile(victim, 'utf8')).toBe('victim-content')
  })

  it('retries transient Windows rename interference and commits the replacement', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.useFakeTimers()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(target, 'old')
    state.renameFailures.push('EACCES', 'EBUSY', 'EPERM')

    const replacement = writeFileAtomic(target, 'new', { mode: 0o600 })
    await vi.waitFor(() => { expect(state.renameAttempts).toBeGreaterThan(0) })
    await vi.runAllTimersAsync()
    await replacement

    expect(state.renameAttempts).toBe(4)
    expect(await readFile(target, 'utf8')).toBe('new')
    expect((await readdir(dir)).filter(entry => entry.includes('.tmp'))).toEqual([])
  })

  it('leaves no temp sibling after bounded Windows rename retries expire', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.useFakeTimers()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(target, 'old')
    state.renameFailures.push(...Array.from({ length: 9 }, () => 'EPERM'))

    const replacement = writeFileAtomic(target, 'new', { mode: 0o600 })
    await vi.waitFor(() => { expect(state.renameAttempts).toBeGreaterThan(0) })
    await vi.runAllTimersAsync()
    await expect(replacement).rejects.toMatchObject({ code: 'EPERM' })

    expect(state.renameAttempts).toBe(9)
    expect(await readFile(target, 'utf8')).toBe('old')
    expect((await readdir(dir)).filter(entry => entry.includes('.tmp'))).toEqual([])
  })

  it('does not retry a Windows rename failure without a transient code', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const dir = await scratch()
    const target = join(dir, 'document')
    state.renameFailures.push('NO_CODE')

    await expect(writeFileAtomic(target, 'new', { mode: 0o600 })).rejects.toThrow(/without a code/)
    expect(state.renameAttempts).toBe(1)
    expect((await readdir(dir)).filter(entry => entry.includes('.tmp'))).toEqual([])
  })

  it('does not retry rename permission failures outside Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const dir = await scratch()
    const target = join(dir, 'document')
    state.renameFailures.push('EPERM')

    await expect(writeFileAtomic(target, 'new', { mode: 0o600 })).rejects.toMatchObject({ code: 'EPERM' })
    expect(state.renameAttempts).toBe(1)
  })
})

describe('withFileLock', () => {
  it('cancels a waiting writer without releasing the current holder', async () => {
    const target = join(await scratch(), 'document')
    const release: PromiseWithResolvers<void> = Promise.withResolvers()
    const entered: PromiseWithResolvers<void> = Promise.withResolvers()
    const holder = withFileLock(target, async () => { entered.resolve(); await release.promise })
    await entered.promise
    const controller = new AbortController()
    const operation = vi.fn(async () => {})
    try {
      const waiter = withFileLock(target, operation, { waitMs: 10_000, signal: controller.signal })
      const rejected = expect(waiter).rejects.toThrow()
      controller.abort()
      await rejected
      expect(operation).not.toHaveBeenCalled()
      expect(await readFile(`${target}.lock`, 'utf8')).toBe(record(process.pid))
      await expect(withFileLock(target, operation, { signal: controller.signal })).rejects.toThrow()
    } finally { release.resolve(); await holder }
    await expect(stat(`${target}.lock`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retries EPERM only when the lock path currently exists', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    const lockPath = `${target}.lock`
    await writeFile(lockPath, 'holder\n')
    const release = setTimeout(() => { void rm(lockPath, { force: true }) }, 50)
    state.lockPermissionFailures = 1
    let called = false

    try {
      await withFileLock(target, async () => { called = true })
    } finally {
      clearTimeout(release)
    }
    expect(called).toBe(true)
  })

  it.each(['win32', 'linux'] as const)('preserves persistent EPERM on %s when no lock path exists', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    const dir = await scratch()
    const operation = vi.fn(async () => {})
    state.lockPermissionFailures = 2

    await expect(withFileLock(join(dir, 'document'), operation)).rejects.toMatchObject({ code: 'EPERM' })
    expect(operation).not.toHaveBeenCalled()
  })

  it('acquires the Windows lock when its holder releases before the contention probe', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, 'holder\n')
    state.lockPermissionFailures = 1
    state.releaseLockBeforeProbe = true
    const operation = vi.fn(async () => 'acquired')

    await expect(withFileLock(target, operation)).resolves.toBe('acquired')
    expect(operation).toHaveBeenCalledOnce()
    expect(await readdir(dir)).toEqual([])
  })

  it('rejects an invalid parent hierarchy before running the operation', async () => {
    const dir = await scratch()
    const parent = join(dir, 'not-a-directory')
    await writeFile(parent, 'occupied')
    let called = false

    await expect(withFileLock(join(parent, 'document'), async () => {
      called = true
    })).rejects.toThrow(/ENOENT|ENOTDIR|not a directory/i)
    expect(called).toBe(false)
  })

  it('takes over a lock whose holder exited', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))

    await expect(withFileLock(target, async () => await readFile(`${target}.lock`, 'utf8'), { waitMs: 0 }))
      .resolves.toBe(record(process.pid))
    expect(await readdir(dir)).toEqual([])
  })

  // Windows reissues an exited PID almost at once, so the real probe runs on POSIX only.
  it.skipIf(process.platform === 'win32')('takes over the lock of a process that really exited', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await once(child, 'exit')
    await writeFile(`${target}.lock`, record(child.pid as number))

    await expect(withFileLock(target, async () => 'acquired', { waitMs: 0 })).resolves.toBe('acquired')
  })

  it('admits one contender at a time when several take over the same exited holder', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    let active = 0
    let overlapped = false

    await Promise.all(Array.from({ length: 8 }, () => withFileLock(target, async () => {
      active += 1
      overlapped ||= active > 1
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
    }, { waitMs: 10_000 })))
    expect(overlapped).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })

  it('takes over a lock whose PID a live process reused after its lease lapsed', async () => {
    // A reboot or a reused PID leaves the probe reporting the crashed holder as alive, which is the case
    // only the renewal window can recover.
    const dir = await scratch()
    const target = join(dir, 'document')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await writeFile(`${target}.lock`, record(process.ppid))
    await writeFile(`${target}.lock.lease`, lease(process.ppid, Date.now() - STALE_WINDOW_MS - 500))

    await expect(withFileLock(target, async () => 'acquired', { waitMs: 5_000 })).resolves.toBe('acquired')
    expect(warn.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/stopped renewing its lease/)
    expect(await readdir(dir)).toEqual([])
  })

  it('waits for a live holder whose lease is current', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(process.ppid))
    await writeFile(`${target}.lock.lease`, lease(process.ppid, Date.now()))
    const operation = vi.fn(async () => {})

    await expect(withFileLock(target, operation, { waitMs: 50 })).rejects.toThrow(/holds it$/)
    expect(operation).not.toHaveBeenCalled()
    expect((await readdir(dir)).sort()).toEqual(['document.lock', 'document.lock.lease'])
  })

  it('ignores a renewal that names a process other than the recorded holder', async () => {
    // A stamp from this contender's own earlier lock generation proves nothing about the holder in place.
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(process.ppid))
    await writeFile(`${target}.lock.lease`, lease(process.pid, Date.now() - STALE_WINDOW_MS - 500))

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/holds it$/)
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(record(process.ppid))
  })

  it('ignores a renewal file that is not a complete stamp', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(process.ppid))
    await writeFile(`${target}.lock.lease`, `${String(process.ppid)}\n`)

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/holds it$/)
  })

  it('renews its lease while a long operation holds the lock', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    const stamps: number[] = []
    await withFileLock(target, async () => {
      for (let tick = 0; tick < 3; tick += 1) {
        await new Promise(resolve => setTimeout(resolve, STALE_WINDOW_MS / 5))
        stamps.push(await leaseStamp(target))
      }
    })
    expect(stamps.every(stamp => Number.isFinite(stamp))).toBe(true)
    expect(Math.max(...stamps)).toBeGreaterThan(Math.min(...stamps))
    expect(await readdir(dir)).toEqual([])
  })

  it('keeps holding the lock when a renewal write fails', async () => {
    state.leaseWriteFailures = 1
    const dir = await scratch()
    const target = join(dir, 'document')

    await expect(withFileLock(target, async () => 'acquired')).resolves.toBe('acquired')
    expect(await readdir(dir)).toEqual([])
  })

  it('takes the lock when the abandoned holder releases it during this takeover claim', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    state.afterClaim = async () => {
      state.afterClaim = undefined
      await rm(`${target}.lock`)
    }

    await expect(withFileLock(target, async () => 'acquired', { waitMs: 5_000 })).resolves.toBe('acquired')
    expect(await readdir(dir)).toEqual([])
  })

  it.each([
    ['a live holder', () => record(process.ppid)],
    ['this process', () => record(process.pid)],
    ['an empty record', () => ''],
    ['an incomplete record', () => '12'],
    ['a record that is not a PID', () => 'holder\n'],
    ['a record naming a process group', () => record(0)],
    ['a record beyond the int32 range', () => '2147483648\n'],
    ['a record beyond the safe integer range', () => '99999999999999999999\n'],
  ])('waits for the lock of %s', async (_label, render) => {
    const dir = await scratch()
    const target = join(dir, 'document')
    const held = render()
    await writeFile(`${target}.lock`, held)
    const operation = vi.fn(async () => {})

    await expect(withFileLock(target, operation, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
    expect(operation).not.toHaveBeenCalled()
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(held)
  })

  it('waits for a holder whose process exists under another user', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target === EXITED_PID) throw Object.assign(new Error('EPERM: injected'), { code: 'EPERM' })
      return kill(target, signal)
    })

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
  })

  it('keeps its own lock when the runtime cannot probe itself', async () => {
    // The browser Worker's process shim reports its own PID as absent.
    probeExited([process.pid])
    const dir = await scratch()
    const target = join(dir, 'document')
    let release = (): void => {}
    const holder = withFileLock(target, () => new Promise<void>((resolve) => { release = resolve }))
    await waitForLock(`${target}.lock`)

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
    release()
    await holder
  })

  it('keeps a lock whose holder reused the exited PID while this contender claimed it', async () => {
    probeExited([EXITED_PID], 1)
    const dir = await scratch()
    const target = join(dir, 'document')
    const held = record(EXITED_PID)
    await writeFile(`${target}.lock`, held)
    state.afterClaim = async () => {
      state.afterClaim = undefined
      await rm(`${target}.lock`)
      await writeFile(`${target}.lock`, held)
    }

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(held)
  })

  it('waits when the exited holder\'s lock cannot be removed', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    state.lockRemovalFails = true
    const operation = vi.fn(async () => {})

    await expect(withFileLock(target, operation, { waitMs: 50 })).rejects.toThrow(/left it behind; it is not holding the lock any longer$/)
    expect(operation).not.toHaveBeenCalled()
  })

  it('waits for a lock it cannot read', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    await mkdir(`${target}.lock`)

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
  })

  it('leaves an exited holder\'s lock to the contender that claimed its record', async () => {
    const dir = await scratch()
    const target = join(dir, 'document')
    probeExited()
    const held = record(EXITED_PID)
    await writeFile(`${target}.lock`, held)
    const claim = `${target}.lock.takeover-${createHash('sha256').update(held).digest('hex').slice(0, 16)}`
    await writeFile(claim, '1\n')

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(held)
  })

  it('keeps a lock that another contender acquired while this one claimed the exited record', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    const successor = record(process.pid)
    state.afterClaim = async () => {
      state.afterClaim = undefined
      await writeFile(`${target}.lock`, successor)
    }

    await expect(withFileLock(target, async () => {}, { waitMs: 50 })).rejects.toThrow(/timed out waiting for the writer lock/)
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(successor)
    expect(await readdir(dir)).toEqual(['document.lock'])
  })

  it('retries after a claim is refused with EPERM', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    state.claimFailure = 'EPERM'
    setTimeout(() => { state.claimFailure = undefined }, 30)

    await expect(withFileLock(target, async () => 'acquired', { waitMs: 10_000 })).resolves.toBe('acquired')
  })

  it('surfaces a claim failure that is not contention', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    state.claimFailure = 'EIO'
    const operation = vi.fn(async () => {})

    await expect(withFileLock(target, operation)).rejects.toMatchObject({ code: 'EIO' })
    expect(operation).not.toHaveBeenCalled()
  })

  it('runs the operation when its claim cannot be removed afterwards', async () => {
    probeExited()
    const dir = await scratch()
    const target = join(dir, 'document')
    await writeFile(`${target}.lock`, record(EXITED_PID))
    state.claimRemovalFails = true

    await expect(withFileLock(target, async () => 'acquired', { waitMs: 0 })).resolves.toBe('acquired')
  })

  it('waits for the caller-stated limit rather than the protocol default', async () => {
    // An operation whose work includes a network round trip legitimately holds
    // the lock far longer than the render-and-rename the default was sized
    // for. The limit is per call so one such operation cannot fail every other
    // writer of the same file, and a caller that states a short one still
    // fails fast.
    const dir = await scratch()
    const target = join(dir, 'document')
    let release = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const holder = withFileLock(target, () => held)
    // The holder owns the lock once its lockfile exists; contending before
    // that would measure nothing.
    await waitForLock(`${target}.lock`)

    // Elapsed time is the assertion that distinguishes a honoured limit from
    // the ignored argument: without it the contender simply waits out the
    // protocol default and fails with the same message.
    const startedAt = Date.now()
    await expect(withFileLock(target, async () => 'impatient', { waitMs: 50 }))
      .rejects.toThrow(/timed out waiting for the writer lock/)
    expect(Date.now() - startedAt).toBeLessThan(1_000)

    const patient = withFileLock(target, async () => 'patient', { waitMs: 10_000 })
    release()
    await holder
    expect(await patient).toBe('patient')
  })
})

describe('linkOrCopyExclusive', () => {
  it('publishes through a hard link where the host supports one', async () => {
    const dir = await scratch()
    const source = join(dir, 'source')
    const target = join(dir, 'target')
    await writeFile(source, 'linked content')

    await linkOrCopyExclusive(source, target)

    expect(await readFile(target, 'utf8')).toBe('linked content')
    // One inode under two names: proves the fast path did not copy.
    expect((await lstat(target)).ino).toBe((await lstat(source)).ino)
  })

  it('copies when the host refuses to hard-link the pair', async () => {
    state.linkFailure = 'EPERM'
    const dir = await scratch()
    const source = join(dir, 'source')
    const target = join(dir, 'target')
    await writeFile(source, 'sandboxed content')

    await linkOrCopyExclusive(source, target)

    expect(await readFile(target, 'utf8')).toBe('sandboxed content')
    expect((await lstat(target)).ino).not.toBe((await lstat(source)).ino)
    // The copy's random-suffix sibling is gone, so the directory holds only the pair.
    expect((await readdir(dir)).sort()).toEqual(['source', 'target'])
  })

  it('keeps link() outcome for a failure the fallback does not cover', async () => {
    state.linkFailure = 'ENOENT'
    const dir = await scratch()

    await expect(linkOrCopyExclusive(join(dir, 'absent'), join(dir, 'target')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(dir)).toEqual([])
  })

  it('keeps link() outcome for a failure that carries no code', async () => {
    state.linkFailure = 'NO_CODE'
    const dir = await scratch()
    const source = join(dir, 'source')
    await writeFile(source, 'content')

    await expect(linkOrCopyExclusive(source, join(dir, 'target')))
      .rejects.toThrow('injected link failure without a code')
  })

  it('fails EEXIST when a name appeared before the copy could be published', async () => {
    state.linkFailure = 'EXDEV'
    const dir = await scratch()
    const source = join(dir, 'source')
    const target = join(dir, 'target')
    await writeFile(source, 'source content')
    await writeFile(target, 'winner content')

    await expect(linkOrCopyExclusive(source, target)).rejects.toMatchObject({
      code: 'EEXIST',
      syscall: 'link',
      path: source,
      dest: target,
    })
    expect(await readFile(target, 'utf8')).toBe('winner content')
    expect((await readdir(dir)).sort()).toEqual(['source', 'target'])
  })

  it('rethrows an unexpected target probe failure and drops the copy', async () => {
    state.linkFailure = 'EACCES'
    state.probeFailure = 'EIO'
    const dir = await scratch()
    const source = join(dir, 'source')
    const target = join(dir, `target${state.probeFailureSuffix}`)
    await writeFile(source, 'content')

    await expect(linkOrCopyExclusive(source, target)).rejects.toMatchObject({ code: 'EIO' })
    expect(await readdir(dir)).toEqual(['source'])
  })
})
