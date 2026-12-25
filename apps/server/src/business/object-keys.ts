import { sql, type SQLWrapper } from 'drizzle-orm'
import type { AudioMetadata } from './dto'
import { fileKinds, songName, type FileKind } from './metadata'

export const objectPrefix = (folder: string, filename: string) => folder + '/' + songName(filename)
type FileVersion = { keyPrefix: string; psLyricsHash: string | null }

// Keep the published annotation readable until the replacement commits.
export const objectKey = (row: FileVersion, kind: FileKind) =>
  row.keyPrefix + '/' + kind + (kind === 'psLyrics' ? '/' + row.psLyricsHash : '')
export const hasFile = (metadata: AudioMetadata, kind: FileKind, psLyricsHash: string | null) =>
  kind === 'psLyrics'
    ? !!psLyricsHash
    : kind === 'audio' || (kind === 'lyrics' ? metadata.hasLyrics : metadata.coverMime !== null)

export function objectKeys(row: FileVersion & { metadata: string }) {
  const metadata = JSON.parse(row.metadata) as AudioMetadata
  return fileKinds.filter(kind => hasFile(metadata, kind, row.psLyricsHash)).map(kind => objectKey(row, kind))
}

// Return NULL for undeclared files, just as the former nullable key columns did.
export function objectKeySql(
  row: { keyPrefix: SQLWrapper; metadata: SQLWrapper; psLyricsHash: SQLWrapper },
  kind: FileKind
) {
  if (kind === 'psLyrics') return sql<string | null>`${row.keyPrefix} || '/psLyrics/' || ${row.psLyricsHash}`
  const key = sql<string>`${row.keyPrefix} || ${'/' + kind}`
  if (kind === 'audio') return key
  const present =
    kind === 'lyrics'
      ? sql`json_extract(${row.metadata}, '$.hasLyrics') = 1`
      : sql`json_extract(${row.metadata}, '$.coverMime') IS NOT NULL`
  return sql<string | null>`CASE WHEN ${present} THEN ${key} ELSE NULL END`
}
