import { test, expect } from 'bun:test'
import { activeLine, parseLyrics, selectLyrics } from '../src/lib/lyrics'

test('the global lyrics preference survives a storage round trip', () => {
  // Use a fresh module instance so the store sees browser storage before initialization.
  const result = Bun.spawnSync([process.execPath, 'run', `${import.meta.dir}/fixtures/lyrics-settings.ts`])
  expect(result.exitCode, result.stderr.toString()).toBe(0)
})

test('switching timelines keeps raw readings and translations at the current position', () => {
  const original = parseLyrics('[00:40]大人\n[00:45]次')
  const ps = parseLyrics('\uFEFF[00:00]start\r\n[00:41.50]大人(お(o)と(to)な(na))\r\n[00:41.5]成人')
  const before = selectLyrics(original, ps, false)
  const after = selectLyrics(original, ps, true)
  expect(before.lines[activeLine(before.lines, 42)]).toEqual({ time: 40, text: ['大人'] })
  expect(after.lines[activeLine(after.lines, 42)]).toEqual({ time: 41.5, text: ['大人(お(o)と(to)な(na))', '成人'] })
  expect(activeLine(ps, 0)).toBe(0)
  expect(activeLine(ps, 41.49)).toBe(0)
  expect(activeLine(original, 1)).toBe(-1)
})

test('the active line follows timestamp boundaries and backward seeks', () => {
  const lines = parseLyrics('[00:09]last\n[00:01]first\n[00:04.25]middle')
  expect(activeLine([], 1)).toBe(-1)
  expect(activeLine(lines)).toBe(-1)
  expect(activeLine(lines, Number.NaN)).toBe(-1)
  expect(activeLine(lines, 0)).toBe(-1)
  expect(activeLine(lines, 4.24)).toBe(0)
  expect(activeLine(lines, 4.25)).toBe(1)
  expect(activeLine(lines, 100)).toBe(2)
  expect(activeLine(lines, 1)).toBe(0)
})

test('a missing or unreadable version falls back without overriding the preference', () => {
  const original = parseLyrics('[00:10][00:03]line')
  const ps = parseLyrics('[00:04]a(b)')
  expect(original.map(line => line.time)).toEqual([3, 10])
  expect(selectLyrics(original, parseLyrics('invalid'), true)).toEqual({ showPs: false, lines: original })
  expect(selectLyrics([], ps, false)).toEqual({ showPs: true, lines: ps })
  expect(selectLyrics([], [], true).lines).toEqual([])
})
