import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { validateAnnotation, type AnnotationLanguage } from '@/lib/annotation'
import { localAudio, type CodexStatus } from '@/lib/local-audio'

export const useAnnotationSettings = create(
  persist(() => ({ model: null as string | null }), { name: 'ying-audio-player-codex' })
)

export const useCodexStatus = create<{
  status?: CodexStatus
  pending?: 'check' | 'login'
  error?: string
}>(() => ({}))

export async function checkCodex(login = false) {
  if (useCodexStatus.getState().pending) return
  useCodexStatus.setState({ pending: login ? 'login' : 'check', error: undefined })
  let error: string | undefined
  if (login) {
    try {
      await localAudio.codexLogin()
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
  }
  try {
    const status = await localAudio.codexStatus()
    useCodexStatus.setState({ status, error: status.state === 'ready' ? undefined : error, pending: undefined })
  } catch {
    useCodexStatus.setState({ status: undefined, error: '检测失败，请重新检测或重启播放器。', pending: undefined })
  }
}

export const useAnnotationJobs = create<ReadonlyMap<number, AnnotationLanguage>>(() => new Map())

export async function annotateSong(
  audioId: number,
  language: AnnotationLanguage,
  confirmOverwrite: (filename: string) => Promise<boolean>
) {
  if (useAnnotationJobs.getState().has(audioId)) return
  useAnnotationJobs.setState(new Map(useAnnotationJobs.getState()).set(audioId, language), true)
  try {
    const { filename, version } = await localAudio.annotationTarget(audioId)
    if (version !== null && !(await confirmOverwrite(filename))) return
    const { source, content } = await localAudio.generateAnnotation(
      audioId,
      version,
      useAnnotationSettings.getState().model,
      language
    )
    validateAnnotation(source, content, language)
    await localAudio.saveAnnotation(audioId, source, content, version)
    return filename
  } finally {
    const jobs = new Map(useAnnotationJobs.getState())
    jobs.delete(audioId)
    useAnnotationJobs.setState(jobs, true)
  }
}
