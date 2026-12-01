/**
 * Cordis plugin publishing the Windows desktop tool set of the `computer` agent preset.
 * @module @deepseek-ai/dsh-computer-use-windows
 */

import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name for the Windows desktop driver. */
export const name = 'computer-use-windows'

/** Services the driver needs before it can publish its tools. */
export const inject = ['tools']

/**
 * The driver is committed JavaScript published beside the PowerShell engine it launches, so the
 * engine stays resolvable from the driver's own module URL instead of a build output path.
 */
const DRIVER = new URL('../tools/index.js', import.meta.url)

/** The Cordis plugin the shipped driver module provides. */
interface DriverModule {
  apply(ctx: Context): void
}

/**
 * Load the Windows desktop driver and let it publish its tools.
 * @param ctx - Context supplying the tool registry the driver registers into.
 * @returns After the driver loaded and registered its tools.
 */
export async function apply(ctx: Context): Promise<void> {
  const driver = (await import(DRIVER.href)) as DriverModule
  driver.apply(ctx)
}
