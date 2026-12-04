/** Roster grouping: a shipped id stays built-in only while no removable bundle declares that row. */

import { describe, expect, it } from 'vitest'
import { isShippedPreset } from '../src/client/preset-group.ts'

describe('preset roster grouping', () => {
  it.each(['standard', 'coding', 'computer'])('keeps the unnamed shipped %s preset built-in', (id) => {
    expect(isShippedPreset({ id }, [])).toBe(true)
  })

  it('groups an unnamed shipped preset an installed bundle declares as custom', () => {
    expect(isShippedPreset({ id: 'coding' }, ['coding'])).toBe(false)
  })

  it.each([
    { preset: { id: 'ptc', name: 'My PTC' }, removable: [] },
    { preset: { id: 'mine', name: 'Mine' }, removable: ['mine'] },
    { preset: { id: 'third-party' }, removable: [] },
  ])('groups a declaration that owns its name as custom: $preset.id', ({ preset, removable }) => {
    expect(isShippedPreset(preset, removable)).toBe(false)
  })
})
