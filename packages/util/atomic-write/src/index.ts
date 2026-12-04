/**
 * Zero-dependency atomic file replacement, exclusive publication, and writer
 * coordination.
 * `writeFileAtomic` writes a random-suffix sibling with exclusive create and
 * the caller's permission bits, then renames it over the target, so readers
 * observe either the old or the new complete content and a replaced file ends
 * up with exactly the stated mode. `linkOrCopyExclusive` publishes an existing
 * file under a name that must not exist yet, copying it where the host refuses
 * a hard link while keeping `link()`'s `EEXIST` failure for an occupied name.
 * `withFileLock` serializes cross-process
 * writers of one file through a `wx`-created `<file>.lock` sibling, so a
 * read-modify-write cycle can never resurrect a state another writer just
 * replaced; readers stay lock-free because the rename commit is atomic. A lock
 * whose recorded holder stopped maintaining it — a process that no longer exists, or one whose renewal
 * lease has lapsed — is taken over, and the evidence for it is logged.
 * @module @deepseek-ai/dsh-atomic-write
 */

import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const WINDOWS_TRANSIENT_RENAME_ERRORS: ReadonlySet<string> = new Set(['EACCES', 'EBUSY', 'EPERM'])
const WINDOWS_RENAME_RETRY_INITIAL_MS = 20
const WINDOWS_RENAME_RETRY_MAX_MS = 200
const WINDOWS_RENAME_RETRY_LIMIT = 8

/** Whether Windows reported temporary interference with an atomic replacement. */
function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  return WINDOWS_TRANSIENT_RENAME_ERRORS.has((error as NodeJS.ErrnoException | null)?.code ?? '')
}

/** Replace the target after bounded retries for transient Windows interference. */
async function renameAtomicTemp(temp: string, filename: string): Promise<void> {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS
  for (let retries = 0;; retries += 1) {
    try {
      await rename(temp, filename)
      return
    } catch (error) {
      if (!isTransientWindowsRenameError(error)) throw error
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT) throw error
    }
    await new Promise(resolve => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS)
  }
}

/**
 * Filesystem options for {@link writeFileAtomic}; `mode` is required so the
 * permission decision stays visible at every call site.
 */
export interface WriteFileAtomicOptions {
  /**
   * Permission bits stamped on the fresh temp inode and carried through the
   * rename (subject to the process umask, like every fresh inode).
   */
  mode: number
  /**
   * Permission bits for parent directories this call creates (subject to the
   * umask; existing directories keep their mode). Omission uses the mkdir
   * default — pass `0o700` when the tree holds user-private data.
   */
  dirMode?: number
}

/**
 * Replace `filename` with `content` in one atomic step, creating parent
 * directories. The content is first written to a random-suffix sibling opened
 * with exclusive create (`wx`): the open refuses to follow a symlink planted
 * at the temp path, and the fresh inode carries `options.mode` through the
 * rename, so replacing a wider-permission file narrows it without a chmod
 * race. The rename also replaces a symlinked target itself instead of writing
 * through to its referent, and the same-directory sibling keeps the rename on
 * one filesystem. Windows replacement retries transient `EACCES`, `EBUSY`,
 * and `EPERM` failures for a bounded interval while the complete temp file
 * remains the rename source. On any remaining failure the temp file is
 * removed and the failure rethrown. Crash durability (fsync) is out of scope.
 * @param filename - final path receiving the content.
 * @param content - complete next file content.
 * @param options - permission bits for the replacement inode.
 */
export async function writeFileAtomic(filename: string, content: string | Uint8Array, options: WriteFileAtomicOptions): Promise<void> {
  await mkdir(dirname(filename), {
    recursive: true,
    ...options.dirMode === undefined ? {} : { mode: options.dirMode },
  })
  // TODO(settings-atomic-durability): Use a replacement that fsyncs the file
  // and parent directory and preserves owner-only permissions on Windows.
  const temp = `${filename}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temp, content, { mode: options.mode, flag: 'wx' })
    await renameAtomicTemp(temp, filename)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** Whether an exclusive create found an existing lock. */
async function isLockContention(error: unknown, lockPath: string): Promise<boolean> {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'EEXIST') return true
  if (code !== 'EPERM') return false
  try {
    await lstat(lockPath)
    return true
  } catch {
    // Keep the original EPERM authoritative when lock existence is unproven.
    return false
  }
}

/**
 * The PID a recoverable record names, or undefined for any other content. A record is recoverable only
 * when it is exactly one decimal PID followed by one newline.
 * @param record Lock contents.
 */
function recordPid(record: string): number | undefined {
  // Any other content is being written or was cut short, which proves nothing about its holder.
  if (!/^\d+\n$/.test(record)) return undefined
  const pid = Number(record.trim())
  // PID 0 addresses the caller's process group, and the probe accepts only positive int32 PIDs.
  return pid === 0 || pid > 0x7fffffff ? undefined : pid
}

/**
 * Whether a signal probe finds no such process; a record naming this process is never taken over.
 * @param pid Process identifier from a lock record.
 */
function processAbsent(pid: number): boolean {
  // This process is running; a runtime whose probe cannot see itself must not take over its own lock.
  if (pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // EPERM means the process exists under another user.
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/**
 * Lease cadence. A holder stamps `${pid} ${epochMs}` into `<lock>.lease` while its operation runs, and a
 * contender calls the lock abandoned once a full stale window passes without a newer stamp. These stay
 * robustness invariants of the cross-process write protocol rather than deployment tunables: the renewal
 * rate is set by how long a stalled event loop may look dead, and the stale window leaves six missed
 * renewals of margin, so neither number is a value a caller has a reason to vary.
 */
const LEASE_RENEW_MS = 250
const LEASE_STALE_MS = 1_500

/** Path of the renewal file that accompanies one writer lock. */
function leasePath(lockPath: string): string {
  return `${lockPath}.lease`
}

/**
 * Stamp this holder's renewal beside the lock it holds.
 * @param path Renewal path for the held lock.
 * @returns Whether the stamp reached disk; a missed renewal only shortens this holder's protection,
 * because the lock file itself remains the claim.
 */
async function renewLease(path: string): Promise<boolean> {
  try {
    await writeFile(path, `${process.pid} ${Date.now()}\n`, { mode: 0o600, flush: true })
    return true
  } catch (error) {
    // A renewal the host refuses leaves the lock intact; the next tick retries it.
    void error
    return false
  }
}

/**
 * The time the recorded holder last renewed its lease, or undefined when no usable stamp names it. A stamp
 * for another PID belongs to a different lock generation and proves nothing about this one.
 * @param lockPath Writer lock path whose renewal file is read.
 * @param holder Process identifier from the lock record.
 */
async function leaseRenewedAt(lockPath: string, holder: number): Promise<number | undefined> {
  const record = await readFile(leasePath(lockPath), 'utf8').catch(() => undefined)
  const stamp = /^(\d+) (\d+)\n$/.exec(record ?? '')
  return stamp !== null && Number(stamp[1]) === holder ? Number(stamp[2]) : undefined
}

/** Evidence that the process a lock record names no longer maintains it. */
interface LockAbandonment {
  /** Process identifier in the lock record. */
  pid: number
  /** Whether the PID is absent, or present while the lease it was renewing has lapsed. */
  reason: 'holder-exited' | 'lease-expired'
}

/**
 * Why the lock names no live holder, or undefined while one maintains it.
 *
 * The lease verdict recovers the case a PID probe cannot prove: a machine rebooted or an unrelated process
 * reused the PID of a crashed holder, so the probe keeps reporting the holder as alive and the lock outlives
 * every successor's patience. A process that never claimed the lock never renews its lease either, so the
 * lease lapses and the lock becomes recoverable.
 * @param lockPath Writer lock path whose record and renewal file are read.
 * @param record Lock contents.
 */
async function lockAbandonment(lockPath: string, record: string): Promise<LockAbandonment | undefined> {
  const pid = recordPid(record)
  if (pid === undefined) return undefined
  if (processAbsent(pid)) return { pid, reason: 'holder-exited' }
  const renewedAt = await leaseRenewedAt(lockPath, pid)
  return renewedAt !== undefined && Date.now() - renewedAt >= LEASE_STALE_MS ? { pid, reason: 'lease-expired' } : undefined
}

/**
 * Report the holder a contender removed and the evidence for it, so a recovered lock is never silent.
 * @param lockPath Writer lock path that was removed.
 * @param abandoned Holder and evidence recorded by {@link lockAbandonment}.
 */
function reportTakeover(lockPath: string, abandoned: LockAbandonment): void {
  console.warn(`atomic-write: removed the stale lock ${lockPath}; process ${abandoned.pid} `
    + (abandoned.reason === 'holder-exited' ? 'is not running' : 'stopped renewing its lease'))
}

/** The lock file's content, or undefined when it cannot be read. */
async function readLockRecord(lockPath: string): Promise<string | undefined> {
  try {
    return await readFile(lockPath, 'utf8')
  } catch (error) {
    // A lock that vanished, or that Windows is still deleting, proves nothing about a holder.
    void error
    return undefined
  }
}

/**
 * Remove the lock when no live holder maintains it. Contenders that read the
 * same record serialize on a claim file named after it. Under the claim, the
 * claimant re-reads the lock and re-checks the abandonment, and removes it only
 * when it still holds that record and that record is still abandoned: the
 * record's holder can no longer release it, and no other contender can remove
 * it without the claim, so a removal never deletes a lock another contender
 * acquired after the abandoned holder's. The holder's renewal file goes with it.
 * @returns Whether this call removed the abandoned holder's lock.
 */
async function takeOverAbandonedLock(lockPath: string): Promise<boolean> {
  const record = await readLockRecord(lockPath)
  if (record === undefined || await lockAbandonment(lockPath, record) === undefined) return false
  const claim = `${lockPath}.takeover-${createHash('sha256').update(record).digest('hex').slice(0, 16)}`
  try {
    await writeFile(claim, `${process.pid}\n`, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    // Another contender owns the claim for this record, or Windows still deletes the claim it released.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'EPERM') return false
    throw error
  }
  try {
    const current = await readLockRecord(lockPath)
    // A live process reused the PID, or resumed renewing, while this contender reached its claim.
    const abandoned = current === undefined || current !== record ? undefined : await lockAbandonment(lockPath, current)
    if (abandoned === undefined) return false
    try {
      await rm(lockPath, { force: true })
    } catch (error) {
      // Windows can refuse the removal while other software briefly holds the file; the next attempt retries.
      void error
      return false
    }
    await rm(leasePath(lockPath), { force: true })
    reportTakeover(lockPath, abandoned)
    return true
  } finally {
    await rm(claim, { force: true }).catch((error: unknown) => {
      // A claim left behind names a record that is no longer the lock, so it blocks no later takeover.
      void error
    })
  }
}

/** Handle that stops lease renewal and clears the renewal file when the operation returns. */
interface LockLease {
  release: () => Promise<void>
}

/**
 * Renew this holder's lease until its operation returns. The lock record keeps its historical one-line PID
 * format so an older build still reads and recovers it; the renewal stamp lives beside it, which bounds a
 * residual lock by {@link LEASE_STALE_MS} instead of by whether the recorded PID happens to be free.
 * @param lockPath Writer lock path already held by this process.
 */
function startLease(lockPath: string): LockLease {
  const path = leasePath(lockPath)
  let pending: Promise<boolean> | undefined
  const renew = (): void => { pending = renewLease(path) }
  renew()
  const timer = setInterval(renew, LEASE_RENEW_MS)
  timer.unref()
  return {
    release: async () => {
      // Stop renewing, let the last stamp land, then clear the file so a short operation leaves nothing behind.
      clearInterval(timer)
      await pending
      await rm(path, { force: true })
    },
  }
}

/**
 * Retry cadence for a contended lock. These stay robustness invariants of the
 * cross-process write protocol rather than deployment tunables: they govern how
 * often a contender asks, which no caller has a reason to vary.
 */
const LOCK_RETRY_INITIAL_MS = 20
const LOCK_RETRY_MAX_MS = 200

/**
 * How long a contender waits when the caller states no limit — sized for the
 * render-and-rename cycle every call site had when this package was written.
 * Expiry fails the contender rather than guessing whether the existing lock
 * still has an owner. How long is *worth* waiting is a property of the
 * operation the lock holder runs, which is why {@link FileLockOptions.waitMs}
 * exists; the value here is the floor for an operation that does file work
 * alone.
 */
const DEFAULT_LOCK_WAIT_MS = 2_000

/** Options for one {@link withFileLock} acquisition. */
export interface FileLockOptions {
  /** Cancel acquisition and contention waits; the operation owns cancellation after it starts. */
  signal?: AbortSignal
  /**
   * Maximum time to wait for the lock, in milliseconds. State one when the
   * holder's operation legitimately runs longer than file work — a credential
   * mutation that refreshes a token performs a network round trip while
   * holding the lock, and leaving the default in place would fail every other
   * writer of the same file for the duration. Waiting is productive: a
   * contender that acquires the lock afterwards re-reads the committed state.
   */
  waitMs?: number
}

/**
 * Hold the cross-process writer lock for `filename` around one operation. The
 * lock is a `wx`-created sibling (`<filename>.lock`); paired with the
 * rename-based commit of {@link writeFileAtomic}, readers stay lock-free and
 * only writers contend. `EEXIST` is contention directly; an `EPERM` is
 * contention only when a fresh `lstat` confirms the lock path exists, covering
 * Windows exclusive-create behavior. Windows retries one unconfirmed EPERM
 * because the holder can release before the probe; a repeated unconfirmed
 * permission error is rethrown. The lock records its holder's PID, and the holder
 * renews a sibling `<filename>.lock.lease` while its operation runs. A contender
 * removes the lock and retries at once when no process with that PID exists
 * (`ESRCH`), or when the PID is present but that lock has gone one stale window
 * without a renewal, which is the only way to recover a lock whose PID a live
 * unrelated process reused. Any other lock, including one whose holder exists
 * under another user (`EPERM`) or whose record is incomplete, is waited for.
 * Contention backs off exponentially and times out after the deadline, and a
 * timeout names whether a process is holding the lock or left it behind. Takeover
 * proves only that the recorded process stopped maintaining it: an operation that
 * starts other writers must stop them with it or leave its successor a way to find
 * them.
 * PIDs are compared on the contender's host, so writers on other hosts or in
 * other PID namespaces sharing the file are unsupported and could both hold
 * the lock. The parent directory must exist.
 * @param filename - the file whose writers this lock serializes.
 * @param operation - the read-render-commit cycle to run while holding the lock.
 * @param options - acquisition options; omitted waits {@link DEFAULT_LOCK_WAIT_MS}.
 * @returns the operation's result; the lock releases on both outcomes.
 */
export async function withFileLock<T>(
  filename: string,
  operation: () => Promise<T>,
  options?: FileLockOptions,
): Promise<T> {
  const lockPath = `${filename}.lock`
  const deadline = Date.now() + (options?.waitMs ?? DEFAULT_LOCK_WAIT_MS)
  let delay = LOCK_RETRY_INITIAL_MS
  let retriedUnconfirmedPermissionError = false
  for (;;) {
    options?.signal?.throwIfAborted()
    try {
      await writeFile(lockPath, `${process.pid}\n`, { mode: 0o600, flag: 'wx' })
      break
    } catch (error) {
      if (!await isLockContention(error, lockPath)) {
        // Windows can release the competing lock between exclusive create and lstat.
        if (process.platform !== 'win32'
          || (error as NodeJS.ErrnoException | null)?.code !== 'EPERM'
          || retriedUnconfirmedPermissionError) throw error
        retriedUnconfirmedPermissionError = true
      } else if (await takeOverAbandonedLock(lockPath)) continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`atomic-write: timed out waiting for the writer lock at ${lockPath}; ${await holderReport(lockPath)}`)
    }
    await wait(delay, undefined, { signal: options?.signal })
    delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS)
  }
  const lease = startLease(lockPath)
  try {
    options?.signal?.throwIfAborted()
    return await operation()
  } finally {
    await lease.release()
    await rm(lockPath, { force: true })
  }
}

/**
 * What was known about the holder when a contender gave up. A live process that is still renewing is named
 * as the writer; any other record may have been left behind by a process that already exited, so the report
 * never sends the reader to stop a process that is not there.
 * @param lockPath Writer lock path the contender could not acquire.
 */
async function holderReport(lockPath: string): Promise<string> {
  const record = await readLockRecord(lockPath) ?? ''
  const pid = recordPid(record)
  if (pid === undefined) return 'its record names no process, so a writer is still completing it'
  return await lockAbandonment(lockPath, record) === undefined
    ? `process ${pid} holds it`
    : `process ${pid} left it behind; it is not holding the lock any longer`
}

/**
 * The `link()` failures that mean this host cannot hard-link the pair. Android
 * app storage refuses the call under SELinux (`EACCES`/`EPERM`), a file
 * filesystem without hard-link support reports `EPERM`/`ENOSYS`/`ENOTSUP`, a
 * target on another device reports `EXDEV`, and a file at the link limit
 * reports `EMLINK`. Every other failure (a missing source, an occupied target)
 * is the caller's own outcome and stays with `link()`.
 */
const LINK_FALLBACK_CODES: ReadonlySet<string> = new Set([
  'EACCES',
  'EPERM',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EXDEV',
  'EMLINK',
])

/**
 * Publish `source` at `target` with `link()`'s exclusive-create semantics,
 * copying instead where this host refuses a hard link (see
 * {@link LINK_FALLBACK_CODES}). The fallback copies `source` to a random-suffix
 * sibling first, so no reader observes a partial file under `target`, and it
 * renames that sibling into place only after an `lstat` proves the name is
 * still free — a target that appeared meanwhile fails with the `EEXIST` shape a
 * racing `link()` produces. The published file then shares no inode with
 * `source`, so a caller that keeps writing through `source` must not rely on
 * `target` following those writes.
 * @param source - the complete existing file to publish, read and copied as-is.
 * @param target - the name to occupy; it must not exist.
 * @returns a promise resolving once `target` names the complete content.
 */
export async function linkOrCopyExclusive(source: string, target: string): Promise<void> {
  try {
    await link(source, target)
    return
  } catch (error) {
    if (!LINK_FALLBACK_CODES.has((error as NodeJS.ErrnoException | null)?.code ?? '')) throw error
  }
  const temporary = `${target}.${randomBytes(6).toString('hex')}.copy`
  await copyFile(source, temporary, constants.COPYFILE_EXCL)
  try {
    try {
      await lstat(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
      await renameAtomicTemp(temporary, target)
      return
    }
    throw Object.assign(new Error(`EEXIST: file already exists, link '${source}' -> '${target}'`), {
      code: 'EEXIST',
      errno: -17,
      syscall: 'link',
      path: source,
      dest: target,
    })
  } finally {
    await rm(temporary, { force: true })
  }
}
