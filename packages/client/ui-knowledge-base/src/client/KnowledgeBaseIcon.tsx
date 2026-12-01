/** Sidebar glyph of the Knowledge entry. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconDatabaseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

/**
 * Render the Knowledge sidebar glyph.
 * @param props - sidebar icon props supplied by the sidebar.
 * @returns the database glyph at the sidebar's icon size.
 */
export function KnowledgeBaseIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconDatabaseOutlineRegular size={size} />
}
