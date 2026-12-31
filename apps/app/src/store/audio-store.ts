import { create } from 'zustand'
import { playModes } from '@/lib/play-mode'
import { useAppStore } from './app-store'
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

export const usePlayerOpen = () => useAudioStore(state => state.showMode !== ShowMode.Hide)

export type PlaybackStore = {
  useAudioStore: typeof useAudioStore
  PlayState: typeof PlayState
  ShowMode: typeof ShowMode
}

const backend = createNativePlayback({ useAudioStore, PlayState, ShowMode })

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
  playAudio,
  updatePlaybackFolder,
  removeLocalFolderFromPlayback,
  removeNetworkFolderFromPlayback
} = backend

export function cyclePlayMode() {
  const { playMode } = useAppStore.getState()
  useAppStore.setState({ playMode: playModes[(playModes.indexOf(playMode) + 1) % playModes.length] })
}
