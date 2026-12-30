export type GithubRelease = {
  tag_name: string
  body: string | null
  draft: boolean
  prerelease: boolean
  assets: { name: string; size: number; digest: string | null }[]
}

export type NetworkFolder = { id: number; name: string }
export type NetworkMutationResult = { ok: boolean }
export type FileKind = 'audio' | 'lyrics' | 'cover' | 'psLyrics'
export type UploadPlan = { id: string | null; unchanged: boolean; requiredFiles: FileKind[] }
export type UploadCheckResult = { unchanged: boolean; supportsPsLyrics?: boolean }
export type AudioMetadata = {
  filename: string
  name: string
  title: string | null
  artist: string | null
  durationMs: number | null
  fileSize: number | null
  hasLyrics: boolean
  coverMime: string | null
}
export type NetworkAudio = AudioMetadata & {
  id: number
  folderId: number
  hash: string
  lyricsHash: string | null
  psLyricsHash?: string | null
}
export type UploadMetadata = AudioMetadata & {
  hash: string
  lyricsHash: string | null
  psLyricsHash?: string | null
}
