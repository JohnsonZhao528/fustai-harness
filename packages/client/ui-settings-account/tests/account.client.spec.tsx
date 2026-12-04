// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, act, within } from '@testing-library/react'
import { useMemo, useSyncExternalStore } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type { AccountDetails, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { PlatformBridge } from '../src/client/PlatformOverlay.tsx'
import { createPlatformPages, type PlatformPages } from '../src/client/platform-pages.ts'
import { AccountPlatformHost } from '../src/client/AccountPlatformHost.tsx'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import type { BonusNotice } from '../src/client/bonus-notices.ts'
import type { AccountMenuProps } from '../src/client/AccountMenu.tsx'
import type {} from '../src/client/index.ts'
import { en, zh, type AccountKey } from '../src/client/locales.ts'
import type { AccountAvatarSnapshot } from '../src/client/account-avatar.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** One resolved theme snapshot per scheme; the slot's theme hook serves these in the application. */
const themeOf = (colorScheme: 'light' | 'dark'): ThemeSnapshot => ({
  preference: colorScheme, skin: 'a', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
  active: { id: colorScheme, colorScheme, tokens: {} }, themes: [], revision: 0,
})

function operationsOf(state: Omit<AccountView, 'links'>, details?: Partial<AccountDetails>, pages?: PlatformPages,
  avatar?: AccountAvatarSnapshot): AccountSectionInjected {
  return {
    ...pages === undefined ? {} : { openPlatformPage: pages.open },
    hooks: {
      account: {
        getSnapshot: () => ({ view: { ...state, links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' } }, details, avatar, failed: false }),
        subscribe: () => () => {},
      },
      theme: { getSnapshot: () => themeOf('light'), subscribe: () => () => {} },
    },
    hasRunningAccountTasks: vi.fn(async () => false),
    contactUs: vi.fn(), showLogin: vi.fn(), setOnboarding: vi.fn(),
    bonusNoticeShown: vi.fn(), bonusNoticeDismissed: vi.fn(),
    refreshAccount: vi.fn(() => Promise.resolve()),
    avatarFailed: vi.fn(),
    start: vi.fn(() => Promise.resolve()), cancel: vi.fn(() => Promise.resolve()), signOut: vi.fn(() => Promise.resolve()),
  }
}

function mount(state: Omit<AccountView, 'links'>, copy: typeof en | typeof zh = en, details?: Partial<AccountDetails>,
  platform?: PlatformBridge, avatar?: AccountAvatarSnapshot) {
  const pages = platform === undefined ? undefined : createPlatformPages()
  const operations = operationsOf(state, details, pages, avatar)
  // AccountSection consumes no global hooks; the slot supplies them in the application.
  const globals = {} as GlobalStandardProps
  render(<>
    <AccountSection {...globals} {...operations}
      useAccount={selector => selector(operations.hooks.account.getSnapshot())}
      useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
      close={() => {}} t={key => key in copy ? copy[key as AccountKey] : key} />
    {/* The application renders this from `shell.overlay`; the settings page only requests a page. */}
    {platform !== undefined && pages !== undefined
      && <SharedPlatformHost Globals={globals} pages={pages} platform={platform} copy={copy} />}
  </>)
  return operations
}

/** Test scaffold for the shell's host: a real page subscription and close. */
function SharedPlatformHost({ Globals, pages, platform, copy }: {
  Globals: GlobalStandardProps
  pages: PlatformPages
  platform: PlatformBridge
  copy: typeof en | typeof zh
}) {
  const subscribe = useMemo(() => (listener: () => void) => pages.subscribe(listener), [pages])
  const usePage = useMemo(
    () => <T,>(selector: (claim: ReturnType<PlatformPages['getSnapshot']>) => T): T =>
      selector(useSyncExternalStore(subscribe, () => pages.getSnapshot())),
    [pages, subscribe],
  )
  return <AccountPlatformHost {...Globals} platform={platform} usePage={usePage}
    closePage={() => { pages.close() }} t={key => key in copy ? copy[key as AccountKey] : key} />
}

/**
 * @param operations - account face the launcher injects.
 * @param snapshot - reads the account state the launcher renders, so a rerender observes the latest value.
 * @param settingsOpen - whether the settings panel covers the sidebar.
 * @returns the sidebar launcher with its framework hooks wired to the test face.
 */
async function accountMenu(operations: AccountSectionInjected, snapshot: () => AccountSnapshot, settingsOpen: boolean) {
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  return <AccountMenu {...({} as GlobalStandardProps)} {...operations}
    settingsOpen={settingsOpen} useAccount={selector => selector(snapshot())} wide
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
    openOnboarding={() => {}} openSettings={() => {}} t={key => en[key as AccountKey]} />
}

it.each([en, zh])('renders account cards without inventing profile data', async (copy) => {
  mount({ status: 'credential-stored', attempt: null }, copy)
  expect(screen.getByText(copy.signedIn)).toBeTruthy()
  expect(screen.getAllByText(copy.loading)).toHaveLength(1)
  expect(screen.getByRole('button', { name: copy.signOut }).hasAttribute('disabled')).toBe(false)
  await expect(`${screen.getByRole('region').textContent}\n`).toMatchFileSnapshot(`./expected/account-${copy === en ? 'en' : 'zh'}.txt`)
})

it('starts sign-in and disables cancellation during persistence', async () => {
  const operations = mount({ status: 'signed-out', attempt: null })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signIn })) })
  expect(operations.start).toHaveBeenCalledOnce()
  cleanup()
  mount({ status: 'signed-out', attempt: { id: 'attempt' as SignInAttemptId, phase: 'committing' } })
  expect(screen.getByRole('button', { name: en.cancel }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('button', { name: en.signIn })).toBeNull()
})

it.each([en, zh].flatMap(copy => ([false, true, 'unknown'] as const).map(running => ({ copy, running }))))('confirms sidebar sign-out with task impact $running', async ({ copy, running }) => {
  const signOut = vi.fn(() => Promise.resolve())
  const openSettings = vi.fn()
  const operations = mount({ status: 'credential-stored', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false} signOut={signOut}
    hasRunningAccountTasks={async () => { if (running === 'unknown') throw new Error('offline'); return running }}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={openSettings}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy.settings }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([copy.settings, copy.signOut])
  await expect(`${screen.getByRole('menu').textContent}\n`).toMatchFileSnapshot(`./expected/menu-${copy === en ? 'en' : 'zh'}.txt`)
  fireEvent.click(screen.getByRole('menuitem', { name: copy.settings }))
  expect(openSettings).toHaveBeenCalledOnce()
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: copy.settings }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: copy.signOut })) })
  expect(signOut).not.toHaveBeenCalled()
  expect(screen.getByText(running === 'unknown' ? copy.signOutUnknownDescription : running ? copy.signOutRunningDescription : copy.signOutDescription)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.signOut })) })
  expect(signOut).toHaveBeenCalledOnce()
  expect(screen.queryByRole('menu')).toBeNull()
})

it.each([en, zh].flatMap(copy => ([false, true, 'unknown'] as const).map(running => ({ copy, running }))))('confirms settings sign-out with task impact $running', async ({ copy, running }) => {
  const signOut = vi.fn(() => Promise.resolve())
  const operations = mount({ status: 'credential-stored', attempt: null }, copy)
  cleanup()
  render(<AccountSection {...({} as GlobalStandardProps)} {...operations} signOut={signOut}
    hasRunningAccountTasks={async () => { if (running === 'unknown') throw new Error('offline'); return running }}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} close={() => {}}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.signOut })) })
  expect(signOut).not.toHaveBeenCalled()
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(running === 'unknown' ? copy.signOutUnknownDescription : running ? copy.signOutRunningDescription : copy.signOutDescription)).toBeTruthy()
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: copy.cancel })) })
  expect(signOut).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.signOut })) })
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: copy.signOut })) })
  expect(signOut).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([en, zh])('updates the Settings menu keycaps and accessible combination from its owner', async (copy) => {
  const operations = mount({ status: 'signed-out', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const props: AccountMenuProps = {
    ...({} as GlobalStandardProps), ...operations, wide: true, settingsOpen: false,
    useAccount: selector => selector(operations.hooks.account.getSnapshot()),
    useTheme: selector => selector(operations.hooks.theme.getSnapshot()),
    openSettings: vi.fn(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: copy.settings })) }),
    openOnboarding: vi.fn(),
    t: key => key in copy ? copy[key as AccountKey] : key,
  }
  const view = render(<AccountMenu {...props} settingsShortcut={{ keys: ['⌘', ','], aria: 'Meta+,' }} />)
  fireEvent.click(screen.getByRole('button', { name: copy.settings }))
  const settings = screen.getByRole('menuitem', { name: copy.settings })
  expect(settings.getAttribute('aria-keyshortcuts')).toBe('Meta+,')
  expect([...settings.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['⌘', ','])

  view.rerender(<AccountMenu {...props} settingsShortcut={{ keys: ['Ctrl', 'Shift', 'S'], aria: 'Control+Shift+S' }} />)
  expect(settings.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+S')
  expect([...settings.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['Ctrl', 'Shift', 'S'])

  view.rerender(<AccountMenu {...props} />)
  expect(settings.hasAttribute('aria-keyshortcuts')).toBe(false)
  expect(settings.querySelector('kbd')).toBeNull()
  fireEvent.click(settings)
  expect(props.openSettings).toHaveBeenCalledOnce()
})

it.each([en, zh])('offers settings from the signed-out account menu', async (copy) => {
  const openSettings = vi.fn()
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={openSettings}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  const trigger = screen.getByRole('button', { name: copy.settings })
  expect(trigger.textContent).toBe(copy.settings)
  expect(trigger.querySelector('svg')).not.toBeNull()
  fireEvent.click(trigger)
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([copy.settings])
  await expect(`${screen.getByRole('menu').textContent}\n`).toMatchFileSnapshot(`./expected/menu-signed-out-${copy === en ? 'en' : 'zh'}.txt`)
  fireEvent.click(screen.getByRole('menuitem', { name: copy.settings }))
  expect(openSettings).toHaveBeenCalledOnce()
})

it('keeps the confirmation dialog open after a failed sign-out', async () => {
  const operations = mount({ status: 'credential-stored', attempt: null })
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const signOut = vi.fn((): Promise<void> => Promise.reject(new Error('account sign-out failed')))
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false}
    signOut={signOut}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide
    openOnboarding={() => {}} openSettings={() => {}} t={key => key in en ? en[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: en.settings }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.signOut })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  // The confirmation dialog owns the failure; the launcher renders no error of its own.
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('alert').textContent).toBe(en.failed)
})

it.each([en, zh])('renders the Platform profile the Host delivered', async (copy) => {
  mount({ status: 'credential-stored', attempt: null }, copy, {
    profile: { status: 'ready', value: { id: null, name: 'Harness Mock (TEST ONLY)', contact: '138****0000' } },
  })
  expect(screen.getByText(copy.signedIn)).toBeTruthy()
  expect(screen.getByText('138****0000')).toBeTruthy()
  expect(screen.queryByText(/¥/)).toBeNull()
  await expect(`${screen.getByRole('region').textContent}\n`).toMatchFileSnapshot(`./expected/details-${copy === en ? 'en' : 'zh'}.txt`)
})

it.each([en, zh])('shows the signed-out settings prompt without Platform links', async (copy) => {
  mount({ status: 'signed-out', attempt: null }, copy)
  expect(screen.getByText(copy.settingsSignedOutTitle)).toBeTruthy()
  expect(screen.getByText(copy.settingsSignedOutDescription)).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
  await expect(`${screen.getByRole('region').textContent}\n`)
    .toMatchFileSnapshot(`./expected/account-signed-out-${copy === en ? 'en' : 'zh'}.txt`)
})


it('opens a Platform page inside Desktop and returns to the same Account settings', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const platform: PlatformBridge = { open: vi.fn(async () => {}), setBounds: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  expect(platform.open).toHaveBeenCalledWith('usage', { x: 0, y: 0, width: 0, height: 0 })
  const back = screen.getByRole('button', { name: en.backToHarness })
  await expect(`${back.parentElement!.parentElement!.textContent}\n`).toMatchFileSnapshot('./expected/platform-header-en.txt')
  await act(async () => { fireEvent.click(back) })
  expect(platform.close).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: en.backToHarness })).toBeNull()
  expect(screen.getByRole('region', { name: en.nav })).toBeTruthy()
})

it('keeps a return action available when the native document fails to load', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const platform: PlatformBridge = {
    open: vi.fn(async () => { throw new Error('load failed') }), setBounds: vi.fn(async () => {}), close: vi.fn(async () => {}),
  }
  const operations = mount({ status: 'credential-stored', attempt: null }, zh, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  expect(platform.open).toHaveBeenCalledWith('usage', { x: 0, y: 0, width: 0, height: 0 })
  expect(screen.getByText(zh.platformFailed)).toBeTruthy()
  const back = screen.getByRole('button', { name: zh.backToHarness })
  await expect(`${back.parentElement!.parentElement!.textContent}\n`).toMatchFileSnapshot('./expected/platform-header-zh.txt')
  await act(async () => { fireEvent.click(back) })
  expect(platform.close).toHaveBeenCalledOnce()
})

it.each([en, zh])('retries the failed Platform destination and removes the error after loading', async (copy) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const loaded = Promise.withResolvers<undefined>()
  const open = vi.fn<PlatformBridge['open']>()
    .mockRejectedValueOnce(new Error('load failed'))
    .mockRejectedValueOnce(new Error('still offline'))
    .mockReturnValueOnce(loaded.promise)
  const platform: PlatformBridge = { open, setBounds: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const operations = mount({ status: 'credential-stored', attempt: null }, copy, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  await expect(`${screen.getByRole('dialog').textContent}\n`)
    .toMatchFileSnapshot(`./expected/platform-error-${copy === en ? 'en' : 'zh'}.txt`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.platformRetry })) })
  expect(screen.getByText(copy.platformFailed)).toBeTruthy()
  const retry = screen.getByRole('button', { name: copy.platformRetry })
  act(() => { retry.focus() })
  await act(async () => { fireEvent.click(retry) })
  expect(open.mock.calls.map(([page]) => page)).toEqual(['usage', 'usage', 'usage'])
  expect(screen.queryByRole('button', { name: copy.platformRetry })).toBeNull()
  expect(screen.getByRole('status', { name: copy.loading })).toBeTruthy()
  // Retrying removes the button that was focused, so the return action keeps
  // keyboard focus instead of dropping it onto the document body.
  const backAgain = screen.getByRole('button', { name: copy.backToHarness })
  expect(document.activeElement).toBe(backAgain)
  await act(async () => { loaded.resolve(undefined); await loaded.promise })
  expect(screen.queryByText(copy.platformFailed)).toBeNull()
  expect(screen.queryByRole('status', { name: copy.loading })).toBeNull()
  expect(document.activeElement).toBe(backAgain)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.backToHarness })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(platform.close).toHaveBeenCalledTimes(3)
})

it('ignores a retried document completing after returning to Account', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const loaded = Promise.withResolvers<undefined>()
  const open = vi.fn<PlatformBridge['open']>()
    .mockRejectedValueOnce(new Error('load failed')).mockReturnValueOnce(loaded.promise)
  const platform: PlatformBridge = { open, setBounds: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.platformRetry })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.backToHarness })) })
  await act(async () => { loaded.resolve(undefined); await loaded.promise })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('region', { name: en.nav })).toBeTruthy()
  expect(platform.close).toHaveBeenCalledTimes(2)
})

it('shows an accessible spinner until the usage page finishes loading', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const loaded = Promise.withResolvers<undefined>()
  const platform: PlatformBridge = { open: () => loaded.promise, setBounds: async () => {}, close: async () => {} }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  const status = screen.getByRole('status', { name: en.loading })
  expect({ accessibleName: status.getAttribute('aria-label'), visibleText: status.textContent }).toMatchInlineSnapshot(`
    {
      "accessibleName": "Loading…",
      "visibleText": "",
    }
  `)
  expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull()
  expect(screen.getByRole('button', { name: en.backToHarness })).toBeTruthy()
  await act(async () => { loaded.resolve(undefined) })
  expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
})

it.each([true, false])('labels the sidebar launcher as Settings without profile identity (wide: %s)', async (wide) => {
  const operations = mount({ status: 'credential-stored', attempt: null }, en, {
    profile: { status: 'ready', value: { id: null, name: 'Preferred name', contact: '138****0000' } },
  })
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
    wide={wide} openSettings={() => {}} openOnboarding={() => {}} t={key => en[key as AccountKey]} />)
  const trigger = screen.getByRole('button', { name: en.settings })
  expect(trigger.textContent).toBe(wide ? en.settings : '')
  expect(trigger.querySelector('img')).toBeNull()
  expect(screen.queryByText('Preferred name')).toBeNull()
  expect(screen.queryByText('138****0000')).toBeNull()
})

it('shows the shared picture outcome in the settings panel', async () => {
  const avatar: AccountAvatarSnapshot = { status: 'ready', url: 'https://example.test/avatar.png' }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, {
    profile: { status: 'ready', value: { id: null, name: 'User', contact: null, avatarUrl: 'https://example.test/avatar.png' } },
  }, undefined, avatar)
  const images = document.querySelectorAll('img')
  expect(images).toHaveLength(1)
  expect(images[0]!.getAttribute('src')).toBe('https://example.test/avatar.png')
  fireEvent.error(images[0]!)
  expect(operations.avatarFailed).toHaveBeenCalledTimes(1)
  expect(operations.avatarFailed).toHaveBeenCalledWith(avatar)
})

it.each(['loading', 'failed'] as const)('shows fallback until the shared avatar is ready (%s)', async (status) => {
  const { AccountAvatar } = await import('../src/client/AccountAvatar.tsx')
  const avatarFailed = vi.fn()
  const view = render(<AccountAvatar avatar={undefined} avatarFailed={avatarFailed} />)
  expect(view.container.querySelector('img')).toBeNull()
  expect(view.container.querySelector('svg')).not.toBeNull()
  view.rerender(<AccountAvatar avatar={{ url: 'https://example.test/avatar.png', status }} avatarFailed={avatarFailed} />)
  expect(view.container.querySelector('img')).toBeNull()
  expect(view.container.querySelector('svg')).not.toBeNull()
  view.rerender(<AccountAvatar avatar={{ url: 'https://example.test/avatar.png', status: 'ready' }} avatarFailed={avatarFailed} />)
  expect(view.container.querySelector('img')!.getAttribute('src')).toBe('https://example.test/avatar.png')
  view.rerender(<AccountAvatar avatar={undefined} avatarFailed={avatarFailed} />)
  expect(view.container.querySelector('img')).toBeNull()
})

it('opens more account information at the configured Platform origin without invoking the embedded bridge', () => {
  const platform: PlatformBridge = { open: vi.fn(), close: vi.fn(), setBounds: vi.fn() }
  mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  const link = screen.getByRole('link', { name: en.accountInfo })
  expect(link.getAttribute('href')).toBe('http://localhost:8081/')
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  fireEvent.click(link)
  expect(platform.open).not.toHaveBeenCalled()
})

it.each([en, zh])('shows a localized toast when the account credential expires', async (copy) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const operations = mount({ status: 'signed-out', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  let expire: (() => void) | undefined
  const unsubscribe = vi.fn()
  const element = <AccountMenu {...({} as GlobalStandardProps)} {...operations}
    settingsOpen={false} subscribeSessionExpired={(listener) => { expire = listener; return unsubscribe }}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in copy ? copy[key as AccountKey] : key} />
  const view = render(element)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { expire!() })
  expect(screen.getByRole('alert').textContent).toContain(copy.sessionExpired)
  await expect(`${screen.getByRole('alert').textContent}\n`).toMatchFileSnapshot(`./expected/expired-${copy === en ? 'en' : 'zh'}.txt`)
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(screen.queryByRole('alert')).toBeNull()
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
  render(element)
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['initializing', 'waiting-browser', 'exchanging'] as const)('shows %s and lets the user cancel the active attempt', async (phase) => {
  const operations = mount({ status: 'signed-out', attempt: { id: 'attempt' as SignInAttemptId, phase, authorizeUrl: 'https://example.test/authorize' } })
  expect(screen.getByRole('link', { name: en.open }).getAttribute('href')).toBe('https://example.test/authorize?theme=light')
  expect(screen.getByRole('status').textContent).toBe(phase === 'initializing' ? en.initializing : phase === 'waiting-browser' ? en.waiting : en.completing)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.cancel })) })
  expect(operations.cancel).toHaveBeenCalledExactlyOnceWith('attempt')
})

it('opens the authorization link with the active application palette and follows later switches', () => {
  const authorizeUrl = 'https://platform.deepseek.com/dsh/authorize?state=example'
  const operations = operationsOf({ status: 'signed-out', attempt: { id: 'attempt' as SignInAttemptId, phase: 'waiting-browser', authorizeUrl } })
  const element = (theme: ThemeSnapshot) => <AccountSection {...({} as GlobalStandardProps)} {...operations}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(theme)} close={() => {}} t={key => key in en ? en[key as AccountKey] : key} />
  const view = render(element(themeOf('dark')))
  expect(screen.getByRole('link', { name: en.open }).getAttribute('href'))
    .toBe('https://platform.deepseek.com/dsh/authorize?state=example&theme=dark')
  view.rerender(element(themeOf('light')))
  expect(screen.getByRole('link', { name: en.open }).getAttribute('href'))
    .toBe('https://platform.deepseek.com/dsh/authorize?state=example&theme=light')
})

it.each(['failed', 'expired'] as const)('allows a new sign-in after the attempt is %s', (phase) => {
  mount({ status: 'signed-out', attempt: { id: 'attempt' as SignInAttemptId, phase } })
  expect(screen.getByRole('button', { name: en.signIn }).hasAttribute('disabled')).toBe(false)
})

it('shows unavailable details and keeps external Platform links usable in a browser', () => {
  mount({ status: 'credential-stored', attempt: null }, en, { profile: { status: 'failed' } })
  expect(screen.getByText(en.profileUnavailable)).toBeTruthy()
  const link = screen.getByRole('link', { name: en.accountInfo })
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  link.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})

it('reports a rejected settings login and disables login while initial state is unavailable', async () => {
  const operations = mount({ status: 'signed-out', attempt: null })
  cleanup()
  let snapshot: AccountSnapshot = { view: undefined, details: undefined, avatar: undefined, failed: true }
  const props = { ...({} as GlobalStandardProps), ...operations,
    start: vi.fn(async () => { throw new Error('unavailable') }),
    useAccount: <T,>(select: (value: AccountSnapshot) => T) => select(snapshot),
    useTheme: <T,>(select: (value: ThemeSnapshot) => T) => select(operations.hooks.theme.getSnapshot()), close: () => {},
    t: (key: string) => en[key as AccountKey],
  }
  const view = render(<AccountSection {...props} />)
  expect(screen.getByRole('button', { name: en.signIn }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('status').textContent).toBe(en.failed)
  snapshot = operations.hooks.account.getSnapshot()
  view.rerender(<AccountSection {...props} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signIn })) })
  expect(screen.getByRole('status').textContent).toBe(en.failed)
})

it('paints the bonus notice under the open settings panel and reports its display once', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const operations = mount({ status: 'credential-stored', attempt: null }, en, {
    profile: { status: 'ready', value: { id: null, name: 'User', contact: null } },
  })
  cleanup()
  const notice = { orderId: 'order-1' as BonusNotice['orderId'], message: 'Awarded 5.00', expiresAt: '2099-01-01T00:00:00Z' }
  // The launcher mounts first; the entry's refresh then delivers the notice while the panel is open.
  let snapshot: AccountSnapshot = operations.hooks.account.getSnapshot()
  const view = render(await accountMenu(operations, () => snapshot, true))
  expect(screen.queryByRole('status')).toBeNull()
  snapshot = { ...snapshot, notice }
  view.rerender(await accountMenu(operations, () => snapshot, true))
  // The settings overlay is translucent, so the card paints underneath it instead of waiting for the exit.
  await vi.waitFor(() => { expect(screen.getByRole('status').textContent).toBe(`${en.bonusNoticeTitle}${notice.message}`) })
  // A card that passed a presented frame reports once even while the panel is open; that report is the acknowledgement.
  await vi.waitFor(() => { expect(operations.bonusNoticeShown).toHaveBeenCalledExactlyOnceWith(notice.orderId) })
  // Leaving the panel keeps the same card without reporting its display a second time.
  view.rerender(await accountMenu(operations, () => snapshot, false))
  await vi.waitFor(() => { expect(screen.getByRole('status').textContent).toBe(`${en.bonusNoticeTitle}${notice.message}`) })
  expect(operations.bonusNoticeShown).toHaveBeenCalledOnce()
})

it('reads once per Settings entry, whatever section the entry opens', async () => {
  const operations = mount({ status: 'credential-stored', attempt: null }, en)
  cleanup()
  let snapshot: AccountSnapshot = operations.hooks.account.getSnapshot()
  const view = render(await accountMenu(operations, () => snapshot, false))
  // The sidebar launcher outlives the panel, so a closed panel reads nothing.
  expect(operations.refreshAccount).not.toHaveBeenCalled()
  view.rerender(await accountMenu(operations, () => snapshot, true))
  expect(operations.refreshAccount).toHaveBeenCalledOnce()
  // Staying open — another section, a tab switch, or an unrelated re-render — is not a new entry.
  snapshot = { ...snapshot, details: { ...snapshot.details, profile: { status: 'ready', value: { id: null, name: 'Later', contact: null } } } }
  view.rerender(await accountMenu(operations, () => snapshot, true))
  view.rerender(await accountMenu(operations, () => snapshot, true))
  expect(operations.refreshAccount).toHaveBeenCalledOnce()
  // Closing and reopening is a new entry, so it reads again.
  view.rerender(await accountMenu(operations, () => snapshot, false))
  view.rerender(await accountMenu(operations, () => snapshot, true))
  expect(operations.refreshAccount).toHaveBeenCalledTimes(2)
})

it('returns from the usage view without reading the account again', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const platform: PlatformBridge = { open: vi.fn(async () => {}), setBounds: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  expect(platform.open).toHaveBeenCalledWith('usage', expect.anything())
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.backToHarness })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(operations.refreshAccount).not.toHaveBeenCalled()
})

it('reports resize failure, ignores late native failures, and tolerates a removed IPC receiver', async () => {
  let resize: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback } observe() {} disconnect() {} })
  const loaded = Promise.withResolvers<undefined>()
  const platform: PlatformBridge = { open: () => loaded.promise,
    setBounds: vi.fn(async () => { throw new Error('resize failed') }), close: vi.fn(async () => { throw new Error('window gone') }) }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('tabindex', '0')
  document.body.append(svg)
  onTestFinished(() => { svg.remove() })
  svg.focus()
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, platform)
  await act(async () => { operations.openPlatformPage!('usage', () => {}) })
  await act(async () => { resize!() })
  expect(platform.setBounds).toHaveBeenCalled()
  expect(screen.getByText(en.platformFailed)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.backToHarness })) })
  await act(async () => { loaded.reject(new Error('late failure')); await loaded.promise.catch(() => {}) })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([en, zh])('shows live model sign-in guidance without replaying it after remount', async (copy) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  let listener: (() => void) | undefined
  const unsubscribe = vi.fn(() => { listener = undefined })
  operations.subscribeModelSignInRequired = (next) => { listener = next; return unsubscribe }
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const element = <AccountMenu {...({} as GlobalStandardProps)} {...operations}
    settingsOpen={false}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in copy ? copy[key as AccountKey] : key} />
  const view = render(element)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { listener?.() })
  expect(screen.getByRole('alert').textContent).toBe(copy.modelSignInRequired)
  act(() => { listener?.() })
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { listener?.() })
  expect(screen.getByRole('alert').textContent).toBe(copy.modelSignInRequired)
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
  render(element)
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['desktopOnboardingVisible', 'onboarding'] as const)('defers bonus display and acknowledgement until %s ends', async (field) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const operations = operationsOf({ status: 'credential-stored', attempt: null })
  const notice = { orderId: 'order-onboarding' as BonusNotice['orderId'], message: 'Awarded 5.00', expiresAt: '2099-01-01T00:00:00Z' }
  let snapshot: AccountSnapshot = { ...operations.hooks.account.getSnapshot(), notice, [field]: true }
  const view = render(await accountMenu(operations, () => snapshot, false))
  expect(screen.queryByText(notice.message)).toBeNull()
  expect(operations.bonusNoticeShown).not.toHaveBeenCalled()
  view.unmount()
  expect(operations.bonusNoticeShown).not.toHaveBeenCalled()
  const reopened = render(await accountMenu(operations, () => snapshot, false))
  expect(screen.queryByText(notice.message)).toBeNull()
  snapshot = { ...snapshot, [field]: false }
  reopened.rerender(await accountMenu(operations, () => snapshot, false))
  await vi.waitFor(() => { expect(operations.bonusNoticeShown).toHaveBeenCalledExactlyOnceWith(notice.orderId) })
  expect(screen.getByText(notice.message)).toBeTruthy()
})
