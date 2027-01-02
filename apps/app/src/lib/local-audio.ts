import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { isMobile } from './platform'
import type { AnnotationLanguage } from './annotation'
import type { AudioInfo } from '@/store/audio-store'

export type LocalAudioFolder = {
  id: number
  name: string
  link: string
  scannedAt: number
}

export type ScanResult = {
  folder: LocalAudioFolder
  warnings: string[]
}

export type LocalAudioInfo = AudioInfo & { filename: string }

export type AnnotationTarget = { filename: string; version: string | null }

export type AnnotationProvider = 'codex' | 'deepseek'

export type HarnessStatus = {
  state: 'missing' | 'broken' | 'incompatible' | 'installed'
  version: string | null
}

export type CodexStatus = {
  state: 'missing' | 'broken' | 'incompatible' | 'signedOut' | 'ready'
  version: string | null
  models: string[]
}

export type LocalAudioCover = {
  mime: string
  data: number[]
}

export const localAudio = {
  pickFolder: () =>
    isMobile ? invoke<string | null>('plugin:local-audio|pick_folder') : open({ multiple: false, directory: true }),
  readAudio: async (audioId: number) =>
    new Uint8Array(await invoke<ArrayBuffer | number[]>('plugin:local-audio|read_audio', { audioId })),
  readLyrics: async (audioId: number) =>
    new Uint8Array(await invoke<ArrayBuffer | number[]>('plugin:local-audio|read_lyrics', { audioId })),
  readPsLyrics: async (audioId: number) =>
    new Uint8Array(
      await invoke<ArrayBuffer | number[]>('plugin:local-audio|read_lyrics', { audioId, annotated: true })
    ),
  annotationTarget: (audioId: number) => invoke<AnnotationTarget>('plugin:local-audio|annotation_target', { audioId }),
  harnessStatus: () => invoke<HarnessStatus>('plugin:local-audio|harness_status'),
  codexStatus: () => invoke<CodexStatus>('plugin:local-audio|codex_status'),
  codexLogin: () => invoke<void>('plugin:local-audio|codex_login'),
  generateAnnotation: (
    audioId: number,
    version: string | null,
    model: string | null,
    language: AnnotationLanguage,
    provider: AnnotationProvider
  ) =>
    invoke<{ source: string; content: string }>('plugin:local-audio|generate_annotation', {
      audioId,
      version,
      model,
      provider,
      language
    }),
  saveAnnotation: (audioId: number, source: string, content: string, version: string | null) =>
    invoke<void>('plugin:local-audio|save_annotation', { audioId, source, content, version }),
  listFolders: () => invoke<LocalAudioFolder[]>('plugin:local-audio|list_folders'),
  importFolder: (path: string) => invoke<ScanResult>('plugin:local-audio|import_folder', { path }),
  listAudios: (folderId: number) => invoke<LocalAudioInfo[]>('plugin:local-audio|list_audios', { folderId }),
  getCover: (audioId: number) => invoke<LocalAudioCover | null>('plugin:local-audio|get_cover', { audioId }),
  removeFolder: (folderId: number) => invoke<void>('plugin:local-audio|remove_folder', { folderId }),
  refreshFolder: (folderId: number) => invoke<ScanResult>('plugin:local-audio|refresh_folder', { folderId })
}
