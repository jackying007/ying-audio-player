import assert from 'node:assert/strict'

const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'window', {
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value)
    }
  }
})
const { useAppStore } = await import('../../src/store/app-store')
assert.equal(useAppStore.getState().preferredLyricMode, 'original')
const name = 'ying-audio-player-settings'
for (const preferredLyricMode of ['annotated', 'reading', 'original'] as const) {
  useAppStore.setState({ preferredLyricMode })
  const saved = storage.get(name)!
  useAppStore.setState({ preferredLyricMode: preferredLyricMode === 'original' ? 'reading' : 'original' })
  storage.set(name, saved)
  await useAppStore.persist.rehydrate()
  assert.equal(useAppStore.getState().preferredLyricMode, preferredLyricMode)
}

for (const [state, expected] of [
  [{ preferPsLyrics: true }, 'annotated'],
  [{ preferPsLyrics: false }, 'original'],
  [{ preferredLyricMode: 'reading', preferPsLyrics: false }, 'reading'],
  [{ preferredLyricMode: 'invalid' }, 'original']
] as const) {
  storage.set(name, JSON.stringify({ state: { ...state, volume: 0.3, playMode: 'shuffle' }, version: 0 }))
  await useAppStore.persist.rehydrate()
  assert.equal(useAppStore.getState().preferredLyricMode, expected)
  assert.equal(useAppStore.getState().volume, 0.3)
  assert.equal(useAppStore.getState().playMode, 'shuffle')
}
