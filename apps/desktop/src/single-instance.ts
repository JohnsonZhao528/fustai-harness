/** Electron single-instance ownership before any Desktop profile lifecycle begins. */

/** Minimal Electron application operations needed for instance ownership. */
export interface DesktopSingleInstanceApplication {
  requestSingleInstanceLock(): boolean
  quit(): void
  on(event: 'second-instance', listener: () => void): unknown
}

/**
 * Claim the process-lifetime Desktop lock and route later launches to the owner.
 * @param application - Electron application singleton.
 * @param focusOwner - focus or recreate the primary window after a later launch.
 * @param reportLockLost - attribute the silent quit of a process that lost the lock; it never throws.
 * @returns true only in the process that may access the Desktop profile.
 */
export function claimDesktopSingleInstance(
  application: DesktopSingleInstanceApplication,
  focusOwner: () => void,
  reportLockLost: () => void,
): boolean {
  if (!application.requestSingleInstanceLock()) {
    // Without this record the launch looks like a self-exit: the window flashes and no path is named.
    reportLockLost()
    application.quit()
    return false
  }
  application.on('second-instance', focusOwner)
  return true
}
