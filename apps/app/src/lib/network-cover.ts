import { invoke } from '@tauri-apps/api/core'
import type { AudioInfo } from '@/store/audio-store'
import { useNetworkSettings } from '@/store/network-settings'

type CoverSong = Pick<AudioInfo, 'id' | 'folderId' | 'folderName' | 'filename'>

const maxBytes = 16 * 1024 * 1024

function newCache() {
  return { covers: new Map<string, Blob>(), loading: new Map<string, Promise<Blob>>(), bytes: 0 }
}

let currentCache = newCache()
useNetworkSettings.subscribe((settings, previous) => {
  if (settings.serverUrl !== previous.serverUrl || settings.token !== previous.token) currentCache = newCache()
})

async function load(audio: CoverSong, coverLink: string) {
  const { serverUrl, token } = useNetworkSettings.getState()
  const bytes = await invoke<ArrayBuffer | number[]>('plugin:native-playback|load_cover', {
    song: { id: audio.id, folderId: audio.folderId, folderName: audio.folderName, filename: audio.filename },
    coverLink,
    serverUrl,
    token
  })
  return new Blob([new Uint8Array(bytes)])
}

export function clearFolderCovers(folderId: number) {
  const cache = currentCache
  const prefix = `${folderId}:`
  for (const [key, cover] of cache.covers) {
    if (!key.startsWith(prefix)) continue
    cache.covers.delete(key)
    cache.bytes -= cover.size
  }
  for (const key of cache.loading.keys()) {
    if (key.startsWith(prefix)) cache.loading.delete(key)
  }
}

export function getNetworkCover(audio: CoverSong, coverLink: string) {
  const cache = currentCache
  const key = `${audio.folderId}:${JSON.stringify([coverLink, audio.folderName, audio.filename])}`
  const existing = cache.covers.get(key)
  if (existing) {
    cache.covers.delete(key)
    cache.covers.set(key, existing)
    return Promise.resolve(existing)
  }

  const loading = cache.loading.get(key)
  if (loading) return loading

  const request = load(audio, coverLink)
    .then(cover => {
      if (cover.size === 0) throw new Error('歌曲封面为空')
      if (cache.loading.get(key) === request && cover.size <= maxBytes) {
        for (const [oldKey, old] of cache.covers) {
          if (cache.bytes + cover.size <= maxBytes) break
          cache.covers.delete(oldKey)
          cache.bytes -= old.size
        }
        cache.covers.set(key, cover)
        cache.bytes += cover.size
      }
      return cover
    })
    .finally(() => {
      if (cache.loading.get(key) === request) cache.loading.delete(key)
    })
  cache.loading.set(key, request)
  return request
}
