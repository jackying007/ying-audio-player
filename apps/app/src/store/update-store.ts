import { create } from 'zustand'
import { Channel, invoke } from '@tauri-apps/api/core'
import { githubApi } from '@/api'
import { resolveRelease, type Build, type Update } from '@/lib/app-update'

type InstallStep = 'ready' | 'permission' | 'restarting'
type Step = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'cancelling' | 'installing' | InstallStep
type UpdateState = {
  step: Step
  build?: Build
  update?: Update
  error?: string
  received: number
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}

const native = {
  info: () => invoke<Build>('plugin:app-update|build_info'),
  latest: () => githubApi.latestRelease(),
  download(id: number, version: string, asset: NonNullable<Update['asset']>, report: (received: number) => void) {
    const progress = new Channel<number>()
    progress.onmessage = report
    return invoke<void>('plugin:app-update|download', {
      id,
      package: { version, ...asset },
      progress
    })
  },
  cancel: (id: number) => invoke<void>('plugin:app-update|cancel', { id }),
  install: (id: number) => invoke<InstallStep>('plugin:app-update|install', { id })
}

export function createUpdateStore(api = native) {
  let id = 0
  const store = create<UpdateState>(() => ({ step: 'idle', received: 0 }))
  const { getState: get, setState: set } = store

  async function loadBuild() {
    if (get().build) return
    try {
      set({ build: await api.info() })
    } catch (e) {
      set({ error: message(e) })
    }
  }

  async function check() {
    if (!['idle', 'current', 'available'].includes(get().step)) return
    set({ step: 'checking', error: undefined, update: undefined, received: 0 })
    try {
      const build = get().build ?? (await api.info())
      set({ build })
      const update = resolveRelease(await api.latest(), build)
      set(update ? { step: 'available', update } : { step: 'current' })
    } catch (e) {
      set({
        step: 'idle',
        error: e instanceof TypeError || e instanceof DOMException ? '无法连接 GitHub，请检查网络后重试。' : message(e)
      })
    }
  }

  async function download() {
    const { step, update } = get()
    if (step !== 'available' || !update?.asset) return
    const task = ++id
    set({ step: 'downloading', received: 0, error: undefined })
    try {
      await api.download(task, update.version, update.asset, received => {
        if (id === task && get().step === 'downloading') set({ received })
      })
      if (get().step === 'cancelling') {
        await api.cancel(task)
        set({ step: 'available' })
      } else set({ step: 'ready' })
    } catch (e) {
      set({ step: 'available', error: get().step === 'cancelling' ? undefined : message(e) })
    }
  }

  async function cancel() {
    const { step } = get()
    if (!['downloading', 'ready', 'permission'].includes(step)) return
    const task = id
    set({ step: 'cancelling' })
    try {
      await api.cancel(task)
      if (step !== 'downloading') set({ step: 'available', error: undefined })
    } catch (e) {
      if (id === task && get().step === 'cancelling') set({ step, error: message(e) })
    }
  }

  async function install() {
    if (!['ready', 'permission'].includes(get().step)) return
    set({ step: 'installing', error: undefined })
    try {
      set({ step: await api.install(id) })
    } catch (e) {
      set({ step: 'available', error: message(e) })
    }
  }

  return { store, loadBuild, check, download, cancel, install }
}

export const appUpdate = createUpdateStore()
