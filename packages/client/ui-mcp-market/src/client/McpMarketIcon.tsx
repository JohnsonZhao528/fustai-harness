/** Sidebar glyph of the MCP market entry. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconApiOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

/**
 * Render the MCP market sidebar glyph.
 * @param props - sidebar icon props supplied by the sidebar.
 * @returns the API glyph at the sidebar's icon size.
 */
export function McpMarketIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconApiOutlineRegular size={size} />
}
