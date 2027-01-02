import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { validateAnnotation, type AnnotationLanguage } from '@/lib/annotation'
import { localAudio, type AnnotationProvider, type CodexStatus, type HarnessStatus } from '@/lib/local-audio'

export const providerNames = { codex: 'Codex', deepseek: 'DeepSeek Harness' }
export const harnessModels = ['deepseek-flash', 'deepseek-v4-pro']

// Keep the existing storage key and model field for Codex users upgrading in place.
export const useAnnotationSettings = create(
  persist(
    () => ({
      provider: 'codex' as AnnotationProvider,
      model: null as string | null,
      harnessModel: harnessModels[0]
    }),
    { name: 'ying-audio-player-codex' }
  )
)

export const useHarnessStatus = create<{
  status?: HarnessStatus
  pending?: 'check'
  error?: string
}>(() => ({}))

export async function checkHarness() {
  if (useHarnessStatus.getState().pending) return
  useHarnessStatus.setState({ pending: 'check', error: undefined })
  try {
    const status = await localAudio.harnessStatus()
    useHarnessStatus.setState({ status, pending: undefined })
  } catch {
    useHarnessStatus.setState({ status: undefined, error: '检测失败，请重新检测或重启播放器。', pending: undefined })
  }
}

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
  const { provider, model, harnessModel } = useAnnotationSettings.getState()
  useAnnotationJobs.setState(new Map(useAnnotationJobs.getState()).set(audioId, language), true)
  try {
    const { filename, version } = await localAudio.annotationTarget(audioId)
    if (version !== null && !(await confirmOverwrite(filename))) return
    const { source, content } = await localAudio.generateAnnotation(
      audioId,
      version,
      provider === 'deepseek' ? (harnessModels.includes(harnessModel) ? harnessModel : harnessModels[0]) : model,
      language,
      provider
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
