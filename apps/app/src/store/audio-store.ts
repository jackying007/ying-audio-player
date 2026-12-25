import { create } from 'zustand'
import { usesNativePlayback } from '@/lib/native-platform'
import { loadPsLyrics } from '@/lib/ps-lyrics'
import { useNetworkSettings } from './network-settings'
import { playModes } from '@/lib/playback-queue'
import { useAppStore } from './app-store'
import { createDesktopPlayback } from './desktop-playback'
import { createNativePlayback } from './native-playback'

export enum ShowMode {
  Hide,
  Bottom,
  Fullscreen
}

export enum PlayState {
  None,
  Playing,
  Paused,
  Ended
}

export type AudioInfo = {
  source?: 'local' | 'network'
  filename?: string
  hash?: string
  lyricsHash?: string | null
  hasPsLyrics?: boolean
  psLyricsHash?: string | null
  psLrcLink?: string
  folderName?: string
  coverLink?: string
  id: number
  folderId: number
  name: string
  title: string | null
  artist: string | null
  durationMs: number | null
  fileSize: number | null
  hasCover: boolean
  hasLyrics: boolean
  scanError: string | null
  link: string
  lrcLink: string
  type: string
}

export type AudioStore = {
  showMode: ShowMode
  playState: PlayState
  isLoading: boolean
  currentAudioInfo?: AudioInfo
  currentLrc?: string
  currentPsLrc?: string
  duration?: number
  currentTime?: number
  audioList: AudioInfo[]
  playlistFolderId?: number
  error?: string
  warning?: string
}

export const useAudioStore = create<AudioStore>(() => ({
  showMode: ShowMode.Hide,
  playState: PlayState.None,
  isLoading: false,
  audioList: []
}))

export const usePlayerOpen = () => {
  const showMode = useAudioStore(state => state.showMode)
  return showMode !== ShowMode.Hide
}

export type PlaybackStore = {
  useAudioStore: typeof useAudioStore
  PlayState: typeof PlayState
  ShowMode: typeof ShowMode
}

export { cachedMap } from './desktop-playback'

const playbackStore: PlaybackStore = { useAudioStore, PlayState, ShowMode }
const nativePlayback = usesNativePlayback ? createNativePlayback(playbackStore) : undefined
const backend = nativePlayback ?? createDesktopPlayback(playbackStore)

// Native snapshots recreate song objects on every state change. Only reload the
// independent sidecar when its identity changes or the local index is refreshed.
let annotationRequest: AbortController | undefined
function refreshPsLyrics(audio?: AudioInfo) {
  annotationRequest?.abort()
  annotationRequest = undefined
  if (useAudioStore.getState().currentPsLrc !== undefined) useAudioStore.setState({ currentPsLrc: undefined })
  if (!audio?.hasPsLyrics) return
  const controller = new AbortController()
  annotationRequest = controller
  void loadPsLyrics(audio, controller.signal)
    .then(currentPsLrc => {
      if (!controller.signal.aborted) useAudioStore.setState({ currentPsLrc })
    })
    .catch(() => {
      // Optional sidecar: leave the original available without changing the preference.
    })
    .finally(() => {
      if (annotationRequest === controller) annotationRequest = undefined
    })
}

useAudioStore.subscribe((state, previousState) => {
  const audio = state.currentAudioInfo
  const previous = previousState.currentAudioInfo
  const retry =
    audio?.hasPsLyrics && !annotationRequest && !state.currentPsLrc && state.isLoading && !previousState.isLoading
  if (
    retry ||
    audio?.id !== previous?.id ||
    audio?.source !== previous?.source ||
    audio?.hasPsLyrics !== previous?.hasPsLyrics ||
    audio?.psLrcLink !== previous?.psLrcLink
  ) {
    refreshPsLyrics(audio)
  }
})
useNetworkSettings.subscribe((settings, previous) => {
  if (
    useAudioStore.getState().currentAudioInfo?.source === 'network' &&
    (settings.serverUrl !== previous.serverUrl || settings.token !== previous.token)
  )
    refreshPsLyrics()
})

export function initAudioPlayback() {
  backend.init()
}

export const {
  pauseAudio,
  replayAudio,
  togglePauseOrPlay,
  playPrevAudio,
  playNextAudio,
  setCurrentTime,
  setVolume,
  invalidateAudioCache,
  removeLocalFolderFromPlayback,
  removeNetworkFolderFromPlayback
} = backend

export const playAudio: ReturnType<typeof createDesktopPlayback>['playAudio'] = (audio, playlist) =>
  backend.playAudio(audio, playlist)

export function cyclePlayMode() {
  const { playMode } = useAppStore.getState()
  useAppStore.setState({ playMode: playModes[(playModes.indexOf(playMode) + 1) % playModes.length] })
}

export function updatePlaybackFolder(folderId: number, source: 'local' | 'network', audios: AudioInfo[]) {
  const player = useAudioStore.getState()
  const current = player.currentAudioInfo
  const active = current?.folderId === folderId && (current.source ?? 'local') === source
  if (
    active &&
    source === 'local' &&
    current.hasPsLyrics &&
    audios.some(item => item.id === current.id && item.hasPsLyrics)
  ) {
    refreshPsLyrics(current)
  }
  if (nativePlayback) {
    nativePlayback.updatePlaybackFolder(folderId, source, audios)
    return
  }
  const matches = (item: AudioInfo) => item.folderId === folderId && (item.source ?? 'local') === source
  if (!active && !player.audioList.some(matches)) return
  const byId = new Map(audios.map(audio => [audio.id, audio]))
  const audioList =
    player.playlistFolderId === folderId && active
      ? audios
      : player.audioList.map(item => (matches(item) ? (byId.get(item.id) ?? item) : item))
  useAudioStore.setState({ audioList, currentAudioInfo: active ? (byId.get(current.id) ?? current) : current })
}
