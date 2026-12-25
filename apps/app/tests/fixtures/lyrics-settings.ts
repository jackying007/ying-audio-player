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
assert.equal(useAppStore.getState().preferPsLyrics, false)
useAppStore.setState({ preferPsLyrics: true })
const name = 'ying-audio-player-settings'
const saved = storage.get(name)!
useAppStore.setState({ preferPsLyrics: false })
storage.set(name, saved)
await useAppStore.persist.rehydrate()
assert.equal(useAppStore.getState().preferPsLyrics, true)
