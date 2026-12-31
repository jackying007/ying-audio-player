import { expect, test } from 'bun:test'
import { isPlayMode } from '../src/lib/play-mode'

test('recognizes only supported persisted modes', () => {
  for (const value of [undefined, null, 0, {}, 'random', '']) expect(isPlayMode(value)).toBe(false)
  for (const value of ['sequence', 'shuffle', 'repeat-one']) expect(isPlayMode(value)).toBe(true)
})
