import { describe, expect, it, vi } from 'vitest'
import { claimDesktopSingleInstance, type DesktopSingleInstanceApplication } from '../src/single-instance.ts'

describe('desktop single-instance ownership', () => {
  it('attributes the lock loss before quitting a second process without registering lifecycle work', () => {
    const order: string[] = []
    const quit = vi.fn(() => { order.push('quit') })
    const on = vi.fn()
    const reportLockLost = vi.fn(() => { order.push('attributed') })
    const application = {
      requestSingleInstanceLock: () => false,
      quit,
      on,
    } satisfies DesktopSingleInstanceApplication

    expect(claimDesktopSingleInstance(application, vi.fn(), reportLockLost)).toBe(false)
    expect(order).toEqual(['attributed', 'quit'])
    expect(on).not.toHaveBeenCalled()
  })

  it('routes a later launch to the primary process', () => {
    let secondInstance: (() => void) | undefined
    const focus = vi.fn()
    const reportLockLost = vi.fn()
    const application = {
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      on: vi.fn((_event: 'second-instance', listener: () => void) => { secondInstance = listener }),
    } satisfies DesktopSingleInstanceApplication

    expect(claimDesktopSingleInstance(application, focus, reportLockLost)).toBe(true)
    secondInstance?.()
    expect(focus).toHaveBeenCalledOnce()
    expect(reportLockLost).not.toHaveBeenCalled()
  })
})
