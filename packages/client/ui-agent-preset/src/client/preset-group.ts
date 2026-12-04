/** Roster grouping: which card belongs to a shipped preset and which to a declaration of the user's own. */
import type { PresetDisplaySource } from './locales.ts'
import { isBuiltInPreset } from './locales.ts'

/**
 * Whether a roster row is the shipped preset rather than a user declaration wearing the
 * same row id. A removable bundle that declares the row owns it, so a nameless shipped id
 * it supplies stays in the custom group instead of following the shipped layer's copy.
 * @param preset - roster row being grouped.
 * @param removable - preset ids a removable bundle declares.
 * @returns true for a nameless shipped id no removable bundle declares.
 */
export function isShippedPreset(preset: PresetDisplaySource, removable: readonly string[]): boolean {
  return isBuiltInPreset(preset) && !removable.includes(preset.id)
}
