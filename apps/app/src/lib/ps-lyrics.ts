import { invoke } from '@tauri-apps/api/core'
import { networkApi } from '@/api'
import { useNetworkSettings } from '@/store/network-settings'
import type { AudioInfo } from '@/store/audio-store'
import { usesNativePlayback } from './native-platform'
import { localAudio } from './local-audio'
import { fileHash } from './file-hash'

async function networkLyrics(audio: AudioInfo, signal: AbortSignal) {
  const { serverUrl, token } = useNetworkSettings.getState()
  const { id: audioId, psLrcLink: link, psLyricsHash: hash } = audio
  if (!link || !hash || !link.startsWith(serverUrl + '/api/')) throw new Error('请刷新网络列表')
  if (usesNativePlayback) {
    const data = await invoke<ArrayBuffer | number[]>('plugin:native-playback|load_ps_lyrics', {
      audioId,
      link,
      hash,
      serverUrl,
      token
    })
    return new Uint8Array(data)
  }
  const connection = await fileHash(new TextEncoder().encode(JSON.stringify([serverUrl, token])))
  const key = { connection, audioId, hash }
  const command = 'plugin:network-cache|ps_lyrics_cache'
  const cached = await invoke<ArrayBuffer>(command, { key }).catch(() => undefined)
  signal.throwIfAborted()
  if (cached?.byteLength) return new Uint8Array(cached)
  const bytes = new Uint8Array(await networkApi.getPsLyrics(link, signal))
  if (!bytes.length || bytes.length > 1024 * 1024 || (await fileHash(bytes)) !== hash)
    throw new Error('音标文件校验失败')
  signal.throwIfAborted()
  void invoke(command, { key, data: bytes }).catch(() => {})
  return bytes
}

export async function loadPsLyrics(audio: AudioInfo, signal: AbortSignal) {
  const bytes =
    audio.source === 'network' ? await networkLyrics(audio, signal) : await localAudio.readPsLyrics(audio.id)
  signal.throwIfAborted()
  return new TextDecoder().decode(bytes)
}
