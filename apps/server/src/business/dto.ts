import { z } from 'zod'
import { fileKinds, songName, uploadLimits } from './metadata'
import { stringIdDto } from './base.validator'

const fileName = z
  .string()
  .min(1)
  .max(255)
  .refine(
    value => !/[\\/]/.test(value) && !Array.from(value).some(char => char.charCodeAt(0) < 32),
    '名称不能包含路径分隔符或控制字符'
  )
const audioMetadata = z.object({
  filename: fileName.refine(value => /\.mp3$/i.test(value) && !['', '.', '..'].includes(songName(value)), '只支持 MP3'),
  name: z.string().min(1).max(1000),
  title: z.string().max(4000).nullable(),
  artist: z.string().max(4000).nullable(),
  durationMs: z.number().finite().nonnegative().nullable(),
  fileSize: z.number().int().nonnegative().max(uploadLimits.audio).nullable(),
  hasLyrics: z.boolean(),
  coverMime: z
    .string()
    .max(100)
    .regex(/^image\/[a-zA-Z0-9.+-]+$/)
    .nullable()
})
export type AudioMetadata = z.infer<typeof audioMetadata>

const fileHash = z.string().regex(/^[a-f0-9]{64}$/, '无效的 SHA-256')

const fileKind = z.enum(fileKinds).optional().catch(undefined)

export const createFolderDto = z.object({ name: fileName })

export const createUploadDto = audioMetadata
  .extend({
    folderId: z.number().int().positive(),
    hash: fileHash,
    lyricsHash: fileHash.nullable(),
    psLyricsHash: fileHash.nullish()
  })
  .refine(value => value.hasLyrics === (value.lyricsHash !== null), '歌词 hash 与歌词声明不一致')
export const updateUploadDto = stringIdDto.extend({ kind: fileKind })
export const checkUploadsDto = z.object({
  folderId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  audios: z
    .array(
      audioMetadata
        .extend({ hash: fileHash, lyricsHash: fileHash.nullable(), psLyricsHash: fileHash.nullish() })
        .refine(value => value.hasLyrics === (value.lyricsHash !== null), '歌词 hash 与歌词声明不一致')
    )
    .min(1)
    .max(100)
})

export const audioListDto = z.object({ folderId: z.coerce.number().int().positive() })
export const audioQueryDto = z.object({
  kind: fileKind,
  hash: z.preprocess(value => (Array.isArray(value) ? value[0] : value), z.string().optional())
})
