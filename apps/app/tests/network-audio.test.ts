import { fileHash } from '../src/lib/file-hash'
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import type { NetworkCacheKey } from '../src/lib/network-cache'

class TestAudio {
  static instance: TestAudio
  #src = ''
  sourceAssignments = 0
  paused = true
  ended = false
  volume = 1
  currentTime = 0
  duration = 100
  listeners = new Map<string, () => void>()
  constructor() {
    TestAudio.instance = this
  }
  get src() {
    return this.#src
  }
  set src(value: string) {
    this.#src = value
    this.sourceAssignments++
    this.paused = true
    this.ended = false
    this.currentTime = 0
  }
  addEventListener(name: string, callback: () => void) {
    this.listeners.set(name, callback)
  }
  removeAttribute() {
    this.#src = ''
  }
  load() {}
  pause() {
    this.paused = true
    this.listeners.get('pause')?.()
  }
  async play() {
    if (playError) throw playError
    if (!this.paused) return
    this.paused = false
    this.listeners.get('playing')?.()
  }
}
let playError: Error | undefined
const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  }
})
Object.defineProperty(globalThis, 'Audio', { configurable: true, value: TestAudio })
const files = new Map<string, Uint8Array>()
let localInvokeHook: ((command: string, input: unknown) => Promise<unknown>) | undefined
let localReadHook: (() => Promise<Uint8Array>) | undefined
const localMediaRequests: { command: string; audioId: number }[] = []
type DiskEntry = { audioPath: string; lyricsPath: string | null }
const diskEntries = new Map<string, DiskEntry>()
const psCacheRequests: unknown[] = []
let diskWriteError = false
let diskWriteHook: (() => Promise<void>) | undefined
let diskReadHook: ((key: NetworkCacheKey) => Promise<DiskEntry | null>) | undefined
mock.module('@tauri-apps/plugin-fs', () => ({
  readFile: async (path: string) => {
    if (path === 'C:/music/song.mp3' && localReadHook) return localReadHook()
    const bytes = files.get(path)
    if (!bytes) throw new Error('missing file')
    return bytes
  },
  readTextFile: async (path: string) => {
    if (!path.startsWith('cache/')) return '[00:01]local lyric'
    const bytes = files.get(path)
    if (!bytes) throw new Error('missing lyrics')
    return new TextDecoder().decode(bytes)
  }
}))
mock.module('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  transformCallback: () => 0,
  invoke: async (command: string, input: { key: NetworkCacheKey } | ArrayBuffer) => {
    if (command === 'plugin:local-audio|read_audio' || command === 'plugin:local-audio|read_lyrics') {
      const { audioId } = input as unknown as { audioId: number }
      localMediaRequests.push({ command, audioId })
      const current = useAudioStore.getState().currentAudioInfo
      const indexed = Object.values(useLocalAudioStore.getState())
        .flatMap(entry => entry.audios ?? [])
        .find(audio => audio.id === audioId)
      const audio = current?.source !== 'network' && current?.id === audioId ? current : (indexed ?? local)
      if (command.endsWith('read_audio') && audioId === 1 && localReadHook)
        return (await localReadHook()).slice().buffer
      const annotated = 'annotated' in input && input.annotated
      const bytes = files.get(annotated ? 'ps:' + audioId : command.endsWith('read_audio') ? audio.link : audio.lrcLink)
      if (!bytes) throw new Error('missing indexed file')
      return bytes.slice().buffer
    }
    if (command.startsWith('plugin:local-audio|') && localInvokeHook) return localInvokeHook(command, input)
    if (command === 'plugin:network-cache|ps_lyrics_cache') {
      psCacheRequests.push(input)
      return
    }
    if (command === 'plugin:network-cache|read_cache') {
      const args = input as { key: NetworkCacheKey }
      return diskReadHook ? diskReadHook(args.key) : (diskEntries.get(JSON.stringify(args.key)) ?? null)
    }
    if (command === 'plugin:network-cache|save_cache') {
      expect(input).toBeInstanceOf(ArrayBuffer)
      const payload = input as ArrayBuffer
      const size = new DataView(payload).getUint32(0, true)
      const args = JSON.parse(new TextDecoder().decode(new Uint8Array(payload, 4, size))) as {
        key: NetworkCacheKey
        lyrics: string | null
      }
      await diskWriteHook?.()
      if (diskWriteError) throw new Error('disk full')
      const identity = JSON.stringify(args.key)
      for (const previous of diskEntries.keys()) {
        const key = JSON.parse(previous) as NetworkCacheKey
        if (key.folderName === args.key.folderName && key.filename === args.key.filename) {
          diskEntries.delete(previous)
        }
      }
      const audioPath = `cache/${identity}/song.mp3`
      const lyricsPath = args.key.hasLyrics ? `cache/${identity}/song.lrc` : null
      files.set(audioPath, new Uint8Array(payload, 4 + size))
      if (lyricsPath) files.set(lyricsPath, new TextEncoder().encode(args.lyrics!))
      diskEntries.set(identity, { audioPath, lyricsPath })
      return
    }
    return []
  }
}))
mock.module('@tauri-apps/plugin-dialog', () => ({ open: async () => null }))
const { useNetworkSettings, normalizeServerUrl } = await import('../src/store/network-settings')
const { networkApi, githubApi, HttpError, connectionSignal } = await import('../src/api')
const { toNetworkAudio: convertNetworkAudio } = await import('../src/lib/network-audio')
const toNetworkAudio = (row: Parameters<typeof convertNetworkAudio>[0]) => ({
  ...convertNetworkAudio(row),
  folderName: '我的音乐'
})
const {
  initAudioPlayback,
  playAudio,
  replayAudio,
  playNextAudio,
  cachedMap,
  invalidateAudioCache,
  useAudioStore,
  PlayState
} = await import('../src/store/audio-store')
initAudioPlayback()
const {
  useNetworkAudioStore,
  loadNetworkFolders,
  loadNetworkAudios,
  syncLocalFolder,
  removeNetworkFolder,
  playAllNetworkAudios
} = await import('../src/store/network-audio-store')
const { useLocalAudioStore, removeLocalFolder, loadFolderAudios, refreshFolder, playAllLocalAudios } =
  await import('../src/store/local-audio-store')
const { useAppStore } = await import('../src/store/app-store')
import type { AudioInfo } from '../src/store/audio-store'

async function playAndSave(...args: Parameters<typeof playAudio>) {
  const result = await playAudio(...args)
  await cachedMap.get(args[0].link)?.saving
  return result
}

afterEach(async () => {
  await Promise.all([...cachedMap.values()].map(cached => cached.saving))
})

const originalFetch = globalThis.fetch
let fetchHandler: (url: string, init: RequestInit) => Promise<Response>
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input))
  if (url.origin === 'https://api.github.com') expect(url.searchParams.has('authToken')).toBe(false)
  else expect(url.searchParams.get('authToken')).toBeTruthy()
  expect(new Headers(init?.headers).has('Authorization')).toBe(false)
  return fetchHandler(String(input), { ...init, method: init?.method?.toUpperCase() })
}) as typeof fetch
afterAll(() => {
  globalThis.fetch = originalFetch
  mock.restore()
})
const row = {
  id: 1,
  folderId: 1,
  filename: 'song.mp3',
  name: 'song',
  title: 'Title',
  artist: 'Artist',
  durationMs: 1000,
  fileSize: 5,
  hasLyrics: false,
  coverMime: null,
  hash: 'a'.repeat(64),
  lyricsHash: 'b'.repeat(64)
}
const local: AudioInfo = {
  ...row,
  link: 'C:/music/song.mp3',
  lrcLink: 'C:/music/song.lrc',
  type: 'audio/mpeg',
  scanError: null,
  hasCover: false
}
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

function audioListFolderId(url: string) {
  const { pathname, searchParams } = new URL(url)
  return pathname === '/api/audio/list' ? searchParams.get('folderId') : null
}

function prepareLocalRemoval() {
  useAppStore.setState({
    localFolderList: [
      { id: 1, name: '音乐', link: 'C:/music', scannedAt: 0 },
      { id: 2, name: '其他', link: 'C:/other', scannedAt: 0 }
    ]
  })
  useLocalAudioStore.setState({ '1': { audios: [local] } }, true)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function syncState(running: boolean) {
  return { running, total: 0, completed: 0, succeeded: 0, skipped: 0, failures: [] }
}

beforeEach(() => {
  playError = undefined
  useAppStore.setState({
    playMode: 'sequence',
    removingFolderIds: [],
    importing: false,
    loading: false,
    localFolderList: []
  })
  localInvokeHook = undefined
  localReadHook = undefined
  localMediaRequests.length = 0
  useNetworkSettings.setState({ serverUrl: '', token: '' })
  useNetworkSettings.setState({ serverUrl: 'http://localhost:8787', token: 'secret' })
  cachedMap.clear()
  files.clear()
  diskEntries.clear()
  psCacheRequests.length = 0
  diskWriteError = false
  diskWriteHook = undefined
  diskReadHook = undefined
  files.set(local.link, new TextEncoder().encode('music'))
  useAudioStore.setState({ currentAudioInfo: undefined, audioList: [], playlistFolderId: undefined, error: undefined })
  useNetworkAudioStore.setState({ syncs: {}, folders: [{ id: 1, name: '我的音乐' }], entries: {} })
  fetchHandler = async () => new Response('music')
})

test('release checks are independent of the music service and never send its token', async () => {
  fetchHandler = async url => {
    expect(url).toBe('https://api.github.com/repos/jackying007/ying-audio-player/releases/latest')
    return json({ tag_name: 'v0.2.0' })
  }
  expect((await githubApi.latestRelease()).tag_name).toBe('v0.2.0')
  useNetworkSettings.setState({ serverUrl: '', token: '' })
  expect((await githubApi.latestRelease()).tag_name).toBe('v0.2.0')
  fetchHandler = async () => new Response('rate limit', { status: 403 })
  await expect(githubApi.latestRelease()).rejects.toThrow('GitHub')
})

test('a WebView playback restriction keeps the loaded song ready for a user retry', async () => {
  playError = new DOMException('Playback requires a gesture', 'NotAllowedError')
  expect(await playAudio(local)).toBe(false)
  expect(useAudioStore.getState()).toMatchObject({
    playState: PlayState.Paused,
    isLoading: false,
    error: '请点按播放按钮继续'
  })
  const loadedSource = TestAudio.instance.src
  playError = undefined
  await replayAudio()
  expect(TestAudio.instance.src).toBe(loadedSource)
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  expect(useAudioStore.getState().error).toBeUndefined()
})

test('play all network songs replaces the queue in folder and song order and starts the first song', async () => {
  await playAudio(local, { audioList: [local], playlistFolderId: 1 })
  useNetworkAudioStore.setState({
    folders: [
      { id: 2, name: '第二个文件夹' },
      { id: 1, name: '我的音乐' }
    ]
  })
  // The later folder responds first; response timing must not change queue order.
  const firstFolder = deferred<Response>()
  const secondFolderLoaded = deferred<void>()
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    const folderId = audioListFolderId(url)
    if (folderId === '2') return firstFolder.promise
    if (folderId === '1') {
      secondFolderLoaded.resolve()
      return json([row])
    }
    return new Response('music')
  }
  const playing = playAllNetworkAudios()
  await secondFolderLoaded.promise
  expect(useAudioStore.getState().currentAudioInfo).toBe(local)
  firstFolder.resolve(
    json([
      { ...row, id: 3, folderId: 2 },
      { ...row, id: 2, folderId: 2 }
    ])
  )
  await playing
  const player = useAudioStore.getState()
  expect(player.audioList.map(audio => audio.id)).toEqual([3, 2, 1])
  expect(player.audioList.map(audio => audio.folderName)).toEqual(['第二个文件夹', '第二个文件夹', '我的音乐'])
  expect(player.audioList.every(audio => audio.source === 'network')).toBe(true)
  expect(player.playlistFolderId).toBeUndefined()
  expect(player.currentAudioInfo).toBe(player.audioList[0])
  expect(player.playState).toBe(PlayState.Playing)
  expect(requests.filter(url => audioListFolderId(url) === null)).toEqual([
    'http://localhost:8787/api/audio/3?kind=audio&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&authToken=secret'
  ])
  playNextAudio()
  expect(useAudioStore.getState().currentAudioInfo?.id).toBe(2)
})

test.each(['local', 'network'] as const)(
  'play all %s songs randomizes the first song in shuffle mode',
  async source => {
    prepareLocalRemoval()
    const other = { ...local, id: 2, folderId: 2, link: 'C:/other/other.mp3' }
    files.set(other.link, new Uint8Array([1]))
    localInvokeHook = async (command, args) => {
      if (command.endsWith('list_audios')) return (args as { folderId: number }).folderId === 1 ? [local] : [other]
    }
    useNetworkAudioStore.setState({
      folders: [
        { id: 1, name: 'Music' },
        { id: 2, name: 'Other' }
      ]
    })
    fetchHandler = async url => {
      const folderId = audioListFolderId(url)
      if (folderId === '1') return json([row])
      if (folderId === '2') return json([{ ...row, id: 2, folderId: 2 }])
      return new Response('music')
    }
    useAppStore.setState({ playMode: 'shuffle' })
    const random = spyOn(Math, 'random').mockReturnValue(0.999)
    try {
      await (source === 'local' ? playAllLocalAudios() : playAllNetworkAudios())
      const player = useAudioStore.getState()
      expect(player.audioList.map(audio => audio.id)).toEqual([1, 2])
      expect(player.playlistFolderId).toBeUndefined()
      expect(player.currentAudioInfo?.id).toBe(2)
      expect(player.playState).toBe(PlayState.Playing)
      playNextAudio()
      expect(useAudioStore.getState().currentAudioInfo?.id).toBe(1)
    } finally {
      random.mockRestore()
    }
  }
)

test.each([false, true])(
  'play all network songs preserves playback for an empty list (no folders: %s)',
  async noFolders => {
    await playAudio(local, { audioList: [local], playlistFolderId: 1 })
    const before = useAudioStore.getState()
    if (noFolders) useNetworkAudioStore.setState({ folders: [] })
    fetchHandler = async () => json([])
    await expect(playAllNetworkAudios()).rejects.toThrow('暂无可播放的音乐')
    expect(useAudioStore.getState()).toBe(before)
  }
)

test('play all network songs preserves playback when any folder request fails', async () => {
  await playAudio(local, { audioList: [local], playlistFolderId: 1 })
  const before = useAudioStore.getState()
  useNetworkAudioStore.setState({
    folders: [
      { id: 1, name: '我的音乐' },
      { id: 2, name: '其他' }
    ]
  })
  fetchHandler = async url =>
    audioListFolderId(url) === '1' ? json([row]) : new Response('加载歌曲失败', { status: 500 })
  await expect(playAllNetworkAudios()).rejects.toThrow('加载歌曲失败')
  expect(useAudioStore.getState()).toBe(before)
})

test.each([200, 401])('play all network songs discards old connection results (status: %s)', async status => {
  await playAudio(local, { audioList: [local], playlistFolderId: 1 })
  const before = useAudioStore.getState()
  const response = deferred<Response>()
  const requested = deferred<void>()
  fetchHandler = async () => {
    requested.resolve()
    return response.promise
  }
  const playing = playAllNetworkAudios()
  await requested.promise
  useNetworkSettings.setState({ token: 'new-secret' })
  response.resolve(status === 200 ? json([row]) : new Response('旧连接已取消', { status }))
  await playing
  expect(useAudioStore.getState()).toBe(before)
})

test.each(['removed', 'removing'])('play all network songs excludes a folder %s during loading', async state => {
  useNetworkAudioStore.setState({
    folders: [
      { id: 1, name: '我的音乐' },
      { id: 2, name: '其他' }
    ]
  })
  const response = deferred<Response>()
  const requested = deferred<void>()
  fetchHandler = async url => {
    const folderId = audioListFolderId(url)
    if (folderId === '1') {
      requested.resolve()
      return response.promise
    }
    if (folderId === '2') return json([{ ...row, id: 2, folderId: 2 }])
    return new Response('music')
  }
  const playing = playAllNetworkAudios()
  await requested.promise
  if (state === 'removed') useNetworkAudioStore.setState({ folders: [{ id: 2, name: '其他' }] })
  else useNetworkAudioStore.setState({ removingFolders: [{ id: 1, name: '我的音乐' }] })
  response.resolve(json([row]))
  await playing
  expect(useAudioStore.getState().audioList.map(audio => audio.id)).toEqual([2])
  expect(useAudioStore.getState().currentAudioInfo?.id).toBe(2)
})

test('removing a local folder clears its index state, queue and cache, preserving other folders', async () => {
  prepareLocalRemoval()
  files.set('C:/other/other.mp3', new Uint8Array([1]))
  const other = { ...local, id: 2, folderId: 2, link: 'C:/other/other.mp3' }
  await playAudio(local, { audioList: [local, other], playlistFolderId: undefined })
  localInvokeHook = async (command, args) => {
    expect(command).toBe('plugin:local-audio|remove_folder')
    expect(args).toEqual({ folderId: 1 })
  }
  expect(await removeLocalFolder(1)).toBe(true)
  expect(useAppStore.getState().localFolderList.map(folder => folder.id)).toEqual([2])
  expect(useLocalAudioStore.getState()['1']).toBeUndefined()
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(useAudioStore.getState().audioList).toEqual([other])
  expect(TestAudio.instance.paused).toBe(true)
  expect(TestAudio.instance.src).toBe('')
  expect(cachedMap.has(local.link)).toBe(false)
})

test('deleting a network folder clears its list, playback and memory cache but preserves disk and local files', async () => {
  const remote = toNetworkAudio(row)
  await playAndSave(remote, { audioList: [remote, local], playlistFolderId: 1 })
  const diskBefore = [...diskEntries.entries()]
  const objectUrl = cachedMap.get(remote.link)!.objectUrl
  const revoke = spyOn(URL, 'revokeObjectURL')
  useNetworkAudioStore.setState({ entries: { '1': { audios: [remote], loading: false } } })
  fetchHandler = async (url, init) => {
    expect(url).toBe('http://localhost:8787/api/folder/1?authToken=secret')
    expect(init.method).toBe('DELETE')
    return json({ ok: true })
  }
  expect(await removeNetworkFolder(1)).toBe(true)
  expect(useNetworkAudioStore.getState().folders).toEqual([])
  expect(useNetworkAudioStore.getState().entries['1']).toBeUndefined()
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(useAudioStore.getState().audioList).toEqual([local])
  expect(TestAudio.instance.src).toBe('')
  expect(cachedMap.has(remote.link)).toBe(false)
  expect(revoke).toHaveBeenCalledWith(objectUrl)
  revoke.mockRestore()
  expect([...diskEntries.entries()]).toEqual(diskBefore)
  expect(files.has(local.link)).toBe(true)
})

test('failed network deletion preserves playback and lists and permits a retry', async () => {
  const remote = toNetworkAudio(row)
  await playAndSave(remote, { audioList: [remote], playlistFolderId: 1 })
  useNetworkAudioStore.setState({ entries: { '1': { audios: [remote], loading: false } } })
  const before = useAudioStore.getState()
  fetchHandler = async () => new Response('密钥错误', { status: 401 })
  await expect(removeNetworkFolder(1)).rejects.toMatchObject({ status: 401, message: '密钥错误' })
  expect(useNetworkAudioStore.getState().folders).toHaveLength(1)
  expect(useNetworkAudioStore.getState().entries['1'].audios).toEqual([remote])
  expect(useNetworkAudioStore.getState().removingFolders).toEqual([])
  expect(useAudioStore.getState()).toBe(before)
  expect(cachedMap.has(remote.link)).toBe(true)
  fetchHandler = async () => json({ ok: true })
  expect(await removeNetworkFolder(1)).toBe(true)
})

test('network deletion and syncing local folders with the same name exclude each other', async () => {
  prepareLocalRemoval()
  useNetworkAudioStore.setState({ folders: [{ id: 7, name: '音乐' }], syncs: { '1': syncState(true) } })
  let calls = 0
  const ready = deferred<void>()
  const pending = deferred<Response>()
  fetchHandler = async (_url, init) => {
    expect(init.method).toBe('DELETE')
    calls++
    ready.resolve()
    return pending.promise
  }
  expect(await removeNetworkFolder(7)).toBe(false)
  expect(calls).toBe(0)
  useNetworkAudioStore.setState({ syncs: {} })
  const deleting = removeNetworkFolder(7)
  await ready.promise
  expect(useNetworkAudioStore.getState().removingFolders).toEqual([{ id: 7, name: '音乐' }])
  expect(await removeNetworkFolder(7)).toBe(false)
  await syncLocalFolder('1')
  expect(calls).toBe(1)
  expect(useNetworkAudioStore.getState().syncs['1']).toBeUndefined()
  pending.resolve(json({ ok: true }))
  expect(await deleting).toBe(true)
  expect(useNetworkAudioStore.getState().removingFolders).toEqual([])
})

test('deleting a network folder invalidates pending folder and song list responses', async () => {
  const foldersReady = deferred<void>()
  const audiosReady = deferred<void>()
  const foldersPending = deferred<Response>()
  const audiosPending = deferred<Response>()
  fetchHandler = async (url, init) => {
    if (init.method === 'DELETE') return json({ ok: true })
    if (new URL(url).pathname.endsWith('/folder/list')) {
      foldersReady.resolve()
      return foldersPending.promise
    }
    audiosReady.resolve()
    return audiosPending.promise
  }
  const loadingFolders = loadNetworkFolders()
  const loadingAudios = loadNetworkAudios('1')
  await Promise.all([foldersReady.promise, audiosReady.promise])
  expect(await removeNetworkFolder(1)).toBe(true)
  foldersPending.resolve(json([{ id: 1, name: '我的音乐' }]))
  audiosPending.resolve(json([row]))
  await Promise.all([loadingFolders, loadingAudios])
  expect(useNetworkAudioStore.getState()).toMatchObject({ folders: [], entries: {}, loading: false })
  fetchHandler = async () => json([{ id: 1, name: '我的音乐' }])
  await loadNetworkFolders()
  await loadNetworkAudios('1')
  expect(useNetworkAudioStore.getState().folders).toEqual([])
  expect(useNetworkAudioStore.getState().entries).toEqual({})
})

test('a folder refresh cannot release a pending deletion lock on the same local folder name', async () => {
  prepareLocalRemoval()
  useNetworkAudioStore.setState({ folders: [{ id: 7, name: '音乐' }] })
  const ready = deferred<void>()
  const pending = deferred<Response>()
  fetchHandler = async (_url, init) => {
    if (init.method === 'DELETE') {
      ready.resolve()
      return pending.promise
    }
    expect(init.method).toBe('GET')
    return json([])
  }
  const deleting = removeNetworkFolder(7)
  await ready.promise
  await loadNetworkFolders()
  expect(useNetworkAudioStore.getState().folders).toEqual([])
  await syncLocalFolder('1')
  expect(useNetworkAudioStore.getState().syncs['1']).toBeUndefined()
  pending.resolve(json({ ok: true }))
  expect(await deleting).toBe(true)
})

test('switching connections prevents an old deletion response from changing new lists and playback', async () => {
  const ready = deferred<void>()
  const pending = deferred<Response>()
  let oldSignal: AbortSignal | null | undefined
  fetchHandler = async (_url, init) => {
    oldSignal = init.signal
    ready.resolve()
    return pending.promise
  }
  const deleting = removeNetworkFolder(1)
  await ready.promise
  useNetworkSettings.setState({ token: 'other' })
  const remote = toNetworkAudio(row)
  useNetworkAudioStore.setState({ folders: [{ id: 1, name: '新连接' }] })
  useAudioStore.setState({ currentAudioInfo: remote, audioList: [remote] })
  const state = useAudioStore.getState()
  pending.resolve(json({ ok: true }))
  expect(await deleting).toBe(false)
  expect(oldSignal?.aborted).toBe(true)
  expect(useNetworkAudioStore.getState().folders).toEqual([{ id: 1, name: '新连接' }])
  expect(useNetworkAudioStore.getState().removingFolders).toEqual([])
  expect(useAudioStore.getState()).toBe(state)
})

test('deleting a network folder stops an in-flight audio download and ignores its late response', async () => {
  const remote = toNetworkAudio(row)
  const ready = deferred<void>()
  const pending = deferred<Response>()
  let signal: AbortSignal | null | undefined
  fetchHandler = async (_url, init) => {
    if (init.method === 'DELETE') return json({ ok: true })
    signal = init.signal
    ready.resolve()
    return pending.promise
  }
  const playing = playAudio(remote, { audioList: [remote], playlistFolderId: 1 })
  await ready.promise
  expect(useAudioStore.getState().isLoading).toBe(true)
  await removeNetworkFolder(1)
  expect(useAudioStore.getState().isLoading).toBe(false)
  expect(signal?.aborted).toBe(true)
  pending.resolve(new Response('music'))
  await playing
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(useAudioStore.getState().audioList).toEqual([])
  expect(TestAudio.instance.src).toBe('')
  expect(cachedMap.has(remote.link)).toBe(false)
})

test('deleting a network folder cancels a disk lookup without downloading or restoring playback', async () => {
  const ready = deferred<void>()
  const pending = deferred<DiskEntry | null>()
  diskReadHook = async () => {
    ready.resolve()
    return pending.promise
  }
  fetchHandler = async (_url, init) => {
    expect(init.method).toBe('DELETE')
    return json({ ok: true })
  }
  const playing = playAudio(toNetworkAudio(row))
  await ready.promise
  await removeNetworkFolder(1)
  pending.resolve(null)
  expect(await playing).toBe(false)
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(cachedMap.size).toBe(0)
})

test('network deletion preserves local playback and another network folder with the same numeric IDs', async () => {
  const remote = toNetworkAudio(row)
  const other = toNetworkAudio({ ...row, id: 2, folderId: 2 })
  await playAndSave(remote)
  await playAndSave(other)
  await playAudio(local, { audioList: [local, remote, other], playlistFolderId: 1 })
  const src = TestAudio.instance.src
  fetchHandler = async () => json({ ok: true })
  await removeNetworkFolder(1)
  expect(useAudioStore.getState().currentAudioInfo).toBe(local)
  expect(useAudioStore.getState().audioList).toEqual([local, other])
  expect(TestAudio.instance.src).toBe(src)
  expect(TestAudio.instance.paused).toBe(false)
  expect(cachedMap.has(local.link)).toBe(true)
  expect(cachedMap.has(other.link)).toBe(true)
  expect(cachedMap.has(remote.link)).toBe(false)
})

test('a later explicit sync recreates a deleted network folder by name', async () => {
  prepareLocalRemoval()
  useNetworkAudioStore.setState({ folders: [{ id: 1, name: '音乐' }] })
  fetchHandler = async () => json({ ok: true })
  await removeNetworkFolder(1)
  fetchHandler = async (url, init) => {
    if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 3, name: '音乐' })
    if (new URL(url).pathname.endsWith('/folder/list')) return json([{ id: 3, name: '音乐' }])
    if (new URL(url).pathname === '/api/upload/check')
      return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
    if (new URL(url).pathname === '/api/upload') {
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body)).folderId).toBe(3)
      return json({ id: null, unchanged: true, requiredFiles: [] })
    }
    if (new URL(url).pathname.endsWith('/audio/list')) return json([{ ...row, folderId: 3 }])
    throw new Error(`Unexpected request: ${url}`)
  }
  await syncLocalFolder('1')
  expect(useNetworkAudioStore.getState().folders).toEqual([{ id: 3, name: '音乐' }])
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ running: false, skipped: 1, failures: [] })
})

test('failed removal preserves the folder, queue and current playback and can be retried', async () => {
  prepareLocalRemoval()
  await playAudio(local, { audioList: [local], playlistFolderId: 1 })
  const before = useAudioStore.getState()
  localInvokeHook = async () => {
    throw new Error('database locked')
  }
  await expect(removeLocalFolder(1)).rejects.toThrow('database locked')
  expect(useAppStore.getState().localFolderList).toHaveLength(2)
  expect(useAppStore.getState().removingFolderIds).toEqual([])
  expect(useAudioStore.getState()).toBe(before)
  expect(useLocalAudioStore.getState()['1']?.audios).toEqual([local])
  localInvokeHook = async () => undefined
  expect(await removeLocalFolder(1)).toBe(true)
})

test('removal blocks duplicate removal, refresh, sync and new playback', async () => {
  prepareLocalRemoval()
  const pending = deferred<void>()
  let calls = 0
  localInvokeHook = async () => {
    calls++
    await pending.promise
  }
  const removing = removeLocalFolder(1)
  expect(await removeLocalFolder(1)).toBe(false)
  await refreshFolder('1')
  await syncLocalFolder('1')
  expect(await playAudio(local)).toBe(false)
  expect(calls).toBe(1)
  pending.resolve()
  await removing
})

test('import, refresh and sync prevent removal', async () => {
  prepareLocalRemoval()
  useAppStore.setState({ importing: true })
  expect(await removeLocalFolder(1)).toBe(false)
  useAppStore.setState({ importing: false })
  useLocalAudioStore.setState({ '1': { refreshing: true } })
  expect(await removeLocalFolder(1)).toBe(false)
  useLocalAudioStore.setState({ '1': { audios: [local] } })
  useNetworkAudioStore.setState({ syncs: { '1': syncState(true) } })
  expect(await removeLocalFolder(1)).toBe(false)
})

test('late folder listing and playback cannot restore a removed folder', async () => {
  prepareLocalRemoval()
  const listing = deferred<AudioInfo[]>()
  const reading = deferred<Uint8Array>()
  localInvokeHook = async command => (command.endsWith('list_audios') ? listing.promise : undefined)
  localReadHook = () => reading.promise
  const load = loadFolderAudios('1')
  const play = playAudio(local, { audioList: [local], playlistFolderId: 1 })
  await removeLocalFolder(1)
  listing.resolve([local])
  reading.resolve(new Uint8Array([1]))
  await Promise.all([load, play])
  expect(useLocalAudioStore.getState()['1']).toBeUndefined()
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(cachedMap.has(local.link)).toBe(false)
})

test('play all excludes folders removed while their lists are loading', async () => {
  prepareLocalRemoval()
  const listing = deferred<AudioInfo[]>()
  const other = { ...local, id: 2, folderId: 2, link: 'C:/other/other.mp3' }
  files.set(other.link, new Uint8Array([1]))
  localInvokeHook = async (command, args) => {
    if (command.endsWith('list_audios'))
      return (args as { folderId: number }).folderId === 1 ? listing.promise : [other]
  }
  const playing = playAllLocalAudios()
  await removeLocalFolder(1)
  listing.resolve([local])
  await playing
  expect(useAudioStore.getState().audioList).toEqual([other])
  expect(useAudioStore.getState().currentAudioInfo).toEqual(other)
})

test('removal preserves network playback with the same folder ID and clears only local sync results', async () => {
  prepareLocalRemoval()
  await playAudio(toNetworkAudio(row))
  const current = useAudioStore.getState().currentAudioInfo
  const src = TestAudio.instance.src
  useNetworkAudioStore.setState({ syncs: { '1': syncState(false), '2': syncState(false) } })
  await removeLocalFolder(1)
  expect(useAudioStore.getState().currentAudioInfo).toBe(current)
  expect(TestAudio.instance.src).toBe(src)
  expect(TestAudio.instance.paused).toBe(false)
  expect(useNetworkAudioStore.getState().syncs['1']).toBeUndefined()
  expect(useNetworkAudioStore.getState().syncs['2']).toBeDefined()
  expect(useNetworkAudioStore.getState().folders).toHaveLength(1)
})

test('settings normalize origins and reject credentials or API paths', () => {
  expect(normalizeServerUrl(' http://localhost:8787/ ')).toBe('http://localhost:8787')
  expect(() => normalizeServerUrl('https://user:password@example.com')).toThrow()
  expect(() => normalizeServerUrl('http://localhost:8787/api')).toThrow()
})

test('playback starts before a slow disk save finishes', async () => {
  let started!: () => void
  let release!: () => void
  const saving = new Promise<void>(resolve => {
    started = resolve
  })
  const blocked = new Promise<void>(resolve => {
    release = resolve
  })
  diskWriteHook = async () => {
    started()
    await blocked
  }
  let playbackResolved = false
  const playback = playAudio(toNetworkAudio(row)).then(() => {
    playbackResolved = true
  })
  await saving
  const stateWhileSaving = useAudioStore.getState().playState
  const loadingWhileSaving = useAudioStore.getState().isLoading
  const resolvedWhileSaving = playbackResolved
  release()
  await playback
  expect(stateWhileSaving).toBe(PlayState.Playing)
  expect(loadingWhileSaving).toBe(false)
  expect(resolvedWhileSaving).toBe(true)
})

test('a late background save failure does not alter the next song', async () => {
  let started!: () => void
  let release!: () => void
  const saving = new Promise<void>(resolve => {
    started = resolve
  })
  const blocked = new Promise<void>(resolve => {
    release = resolve
  })
  diskWriteHook = async () => {
    started()
    await blocked
    throw new Error('disk full')
  }
  const remote = toNetworkAudio(row)
  await playAudio(remote)
  await saving
  const pending = cachedMap.get(remote.link)!.saving
  await playAudio(local)
  release()
  await pending
  expect(useAudioStore.getState().currentAudioInfo?.link).toBe(local.link)
  expect(useAudioStore.getState().warning).toBeUndefined()
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
})

test('replaying while persistence is pending does not start a duplicate save', async () => {
  let started!: () => void
  let release!: () => void
  let writes = 0
  const saving = new Promise<void>(resolve => {
    started = resolve
  })
  const blocked = new Promise<void>(resolve => {
    release = resolve
  })
  diskWriteHook = async () => {
    writes++
    started()
    await blocked
  }
  const remote = toNetworkAudio(row)
  await playAudio(remote)
  await saving
  await playAudio(remote)
  release()
  await cachedMap.get(remote.link)?.saving
  expect(writes).toBe(1)
})

test.each([false, true])('replaying a cached song only loads a source if the track changed (%s)', async switchTrack => {
  const remote = toNetworkAudio(row)
  expect(await playAndSave(remote)).toBe(true)
  const audio = TestAudio.instance
  const cachedUrl = audio.src
  if (switchTrack) {
    expect(await playAudio(local)).toBe(true)
  } else {
    audio.currentTime = 35
    audio.listeners.get('durationchange')?.()
  }

  const sourceAssignments = audio.sourceAssignments
  const load = spyOn(audio, 'load')
  try {
    expect(await playAudio(remote)).toBe(true)
    expect(load).not.toHaveBeenCalled()
    expect(audio.sourceAssignments - sourceAssignments).toBe(switchTrack ? 1 : 0)
    expect(audio.src).toBe(cachedUrl)
    if (!switchTrack) {
      expect(audio.currentTime).toBe(0)
      expect(useAudioStore.getState().duration).toBe(audio.duration)
    }
    expect(useAudioStore.getState()).toMatchObject({ isLoading: false, playState: PlayState.Playing })
  } finally {
    load.mockRestore()
  }
})

test.each(['local', 'network'] as const)(
  'loading covers %s reads until audio actually starts playing',
  async source => {
    const reading = deferred<Uint8Array>()
    const starting = deferred<void>()
    const ready = deferred<void>()
    localReadHook = () => reading.promise
    fetchHandler = async () => new Response((await reading.promise).slice().buffer)
    const originalPlay = TestAudio.instance.play.bind(TestAudio.instance)
    const play = spyOn(TestAudio.instance, 'play').mockImplementation(async () => {
      ready.resolve()
      await starting.promise
      await originalPlay()
    })
    try {
      const playing = playAudio(source === 'network' ? toNetworkAudio(row) : local)
      expect(useAudioStore.getState().isLoading).toBe(true)
      reading.resolve(new Uint8Array([1]))
      await ready.promise
      expect(useAudioStore.getState().isLoading).toBe(true)
      starting.resolve()
      await playing
      expect(useAudioStore.getState()).toMatchObject({ isLoading: false, playState: PlayState.Playing })
    } finally {
      starting.resolve()
      play.mockRestore()
    }
  }
)

test('failed downloads and playback clear loading', async () => {
  fetchHandler = async () => new Response('下载失败', { status: 500 })
  expect(await playAudio(toNetworkAudio(row))).toBe(false)
  expect(useAudioStore.getState()).toMatchObject({ isLoading: false, playState: PlayState.Paused })
  const play = spyOn(TestAudio.instance, 'play').mockRejectedValue(new Error('无法解码'))
  try {
    expect(await playAudio(local)).toBe(false)
    expect(useAudioStore.getState()).toMatchObject({ isLoading: false, playState: PlayState.Paused })
  } finally {
    play.mockRestore()
  }
})

test('an old read finishing cannot clear loading for a newer song', async () => {
  const reading = deferred<Uint8Array>()
  const downloading = deferred<Response>()
  localReadHook = () => reading.promise
  fetchHandler = async () => downloading.promise
  const first = playAudio(local)
  const remote = toNetworkAudio(row)
  const second = playAudio(remote)
  reading.resolve(new Uint8Array([1]))
  await first
  expect(useAudioStore.getState()).toMatchObject({ currentAudioInfo: remote, isLoading: true })
  downloading.resolve(new Response('music'))
  await second
  expect(useAudioStore.getState()).toMatchObject({ currentAudioInfo: remote, isLoading: false })
})

test('network playback downloads with auth and retains the metadata and playlist', async () => {
  const urls: string[] = []
  fetchHandler = async (url, init) => {
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    expect(new URL(url).searchParams.get('authToken')).toBe('secret')
    urls.push(url)
    return new Response(url.includes('lyrics') ? '[00:01]cloud lyric' : 'music')
  }
  const audio = toNetworkAudio({ ...row, hasLyrics: true })
  await playAndSave(audio, { audioList: [audio], playlistFolderId: 1 })
  expect(urls).toHaveLength(2)
  expect(useAudioStore.getState()).toMatchObject({
    currentAudioInfo: { title: 'Title', source: 'network' },
    currentLrc: '[00:01]cloud lyric',
    playState: PlayState.Playing
  })
  expect(TestAudio.instance.src.startsWith('blob:')).toBe(true)
})
test('late download cannot replace a more recently selected song', async () => {
  let resolve!: (response: Response) => void
  let started!: () => void
  const downloading = new Promise<void>(done => {
    started = done
  })
  fetchHandler = async url =>
    new URL(url).pathname === '/api/audio/1'
      ? await new Promise<Response>(done => {
          resolve = done
          started()
        })
      : new Response('new song')
  const first = playAndSave(toNetworkAudio(row))
  await downloading
  const second = toNetworkAudio({ ...row, id: 2, name: 'second' })
  await playAndSave(second)
  const src = TestAudio.instance.src
  resolve(new Response('old song'))
  await first
  expect(useAudioStore.getState().currentAudioInfo?.name).toBe('second')
  expect(TestAudio.instance.src).toBe(src)
})
test('local and network cache invalidation are isolated and connection changes stop network playback', async () => {
  await playAndSave(local)
  const remote = toNetworkAudio(row)
  await playAndSave(remote)
  expect(cachedMap.size).toBe(2)
  invalidateAudioCache(1)
  expect(cachedMap.has(remote.link)).toBe(true)
  expect(cachedMap.has(local.link)).toBe(false)
  useNetworkSettings.setState({ token: 'changed' })
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
  expect(TestAudio.instance.src).toBe('')
  expect(cachedMap.size).toBe(0)
  await playAndSave(local)
  const src = TestAudio.instance.src
  useNetworkSettings.setState({ token: 'changed-again' })
  expect(TestAudio.instance.src).toBe(src)
  expect(useAudioStore.getState().currentAudioInfo?.link).toBe(local.link)
})
test('lyric failures warn without preventing audio playback', async () => {
  fetchHandler = async url =>
    url.includes('lyrics') ? new Response('missing', { status: 404 }) : new Response('music')
  await playAndSave(toNetworkAudio({ ...row, hasLyrics: true }))
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  expect(useAudioStore.getState().warning).toContain('歌词加载失败')
  expect(diskEntries.size).toBe(0)
})

test('persisted audio and lyrics play without requests after the memory cache is cleared', async () => {
  const audio = { ...toNetworkAudio({ ...row, hasLyrics: true }), folderName: '我的音乐' }
  fetchHandler = async url => new Response(url.includes('lyrics') ? '[00:01]persisted lyric' : 'music')
  await playAndSave(audio)
  expect(diskEntries.size).toBe(1)
  const [identity] = diskEntries.keys()
  expect(JSON.parse(identity)).toMatchObject({
    folderName: '我的音乐',
    filename: 'song.mp3',
    hash: 'a'.repeat(64),
    lyricsHash: 'b'.repeat(64)
  })
  expect(identity).not.toContain('secret')
  cachedMap.clear()
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    throw new Error('offline')
  }
  expect(await playAndSave(audio)).toBe(true)
  expect(requests).toEqual([])
  expect(useAudioStore.getState().currentLrc).toBe('[00:01]persisted lyric')
  expect(useAudioStore.getState().warning).toBeUndefined()
})

test('songs without lyrics persist and play locally, while a new hash downloads again', async () => {
  await playAndSave(toNetworkAudio(row))
  expect([...diskEntries.values()][0].lyricsPath).toBeNull()
  cachedMap.clear()
  let requests = 0
  fetchHandler = async () => {
    requests++
    return new Response('new music')
  }
  expect(await playAndSave(toNetworkAudio(row))).toBe(true)
  expect(requests).toBe(0)
  await playAndSave(toNetworkAudio({ ...row, hash: 'd'.repeat(64), lyricsHash: 'b'.repeat(64) }))
  expect(requests).toBe(1)
})

test('missing disk audio or lyrics falls back to downloading and repairs the cache', async () => {
  const audio = toNetworkAudio({ ...row, hasLyrics: true })
  fetchHandler = async url => new Response(url.includes('lyrics') ? 'lyrics' : 'music')
  await playAndSave(audio)
  const entry = [...diskEntries.values()][0]
  for (const missing of [entry.audioPath, entry.lyricsPath!]) {
    cachedMap.clear()
    files.delete(missing)
    let requests = 0
    fetchHandler = async url => {
      requests++
      return new Response(url.includes('lyrics') ? 'lyrics' : 'music')
    }
    expect(await playAndSave(audio)).toBe(true)
    expect(requests).toBe(2)
    expect(files.has(missing)).toBe(true)
  }
})

test('disk read errors fall back to the network', async () => {
  diskReadHook = async () => {
    throw new Error('unreadable disk')
  }
  let requests = 0
  fetchHandler = async () => {
    requests++
    return new Response('music')
  }
  expect(await playAndSave(toNetworkAudio(row))).toBe(true)
  expect(requests).toBe(1)
})

test('disk write failures do not stop playback and retry from memory without downloading', async () => {
  diskWriteError = true
  const audio = toNetworkAudio(row)
  expect(await playAndSave(audio)).toBe(true)
  expect(useAudioStore.getState().warning).toContain('缓存保存失败')
  expect(diskEntries.size).toBe(0)
  diskWriteError = false
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    throw new Error('should not download')
  }
  expect(await playAndSave(audio)).toBe(true)
  expect(requests).toEqual([])
  expect(diskEntries.size).toBe(1)
  expect(useAudioStore.getState().warning).toBeUndefined()
})

test('retrying failed lyrics completes the persistent cache without downloading audio again', async () => {
  const audio = toNetworkAudio({ ...row, hasLyrics: true })
  fetchHandler = async url =>
    url.includes('lyrics') ? new Response('missing', { status: 404 }) : new Response('music')
  await playAndSave(audio)
  expect(diskEntries.size).toBe(0)
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    return new Response('recovered lyrics')
  }
  await playAndSave(audio)
  expect(requests).toEqual([audio.lrcLink + '&authToken=secret'])
  expect(useAudioStore.getState().currentLrc).toBe('recovered lyrics')
  expect(diskEntries.size).toBe(1)
})

test('changing credentials or the server never reuses a different connection at the same file path', async () => {
  await playAndSave(toNetworkAudio(row))
  let requests = 0
  fetchHandler = async () => {
    requests++
    return new Response('music')
  }
  useNetworkSettings.setState({ token: 'other' })
  await playAndSave(toNetworkAudio(row))
  useNetworkSettings.setState({ serverUrl: 'https://other.example' })
  await playAndSave(toNetworkAudio(row))
  expect(requests).toBe(2)
  useNetworkSettings.setState({ serverUrl: 'http://localhost:8787', token: 'secret' })
  await playAndSave(toNetworkAudio(row))
  expect(requests).toBe(3)
})

test('a connection change during a disk lookup cancels playback without downloading or saving', async () => {
  let resolve!: (entry: DiskEntry | null) => void
  let started!: () => void
  const reading = new Promise<void>(done => {
    started = done
  })
  diskReadHook = async () =>
    new Promise<DiskEntry | null>(done => {
      resolve = done
      started()
    })
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    return new Response('music')
  }
  const playback = playAndSave(toNetworkAudio(row))
  await reading
  useNetworkSettings.setState({ token: 'changed' })
  resolve(null)
  await playback
  expect(requests).toEqual([])
  expect(diskEntries.size).toBe(0)
  expect(useAudioStore.getState().currentAudioInfo).toBeUndefined()
})

test('network folder names are carried into the playback metadata', async () => {
  useNetworkAudioStore.setState({ folders: [{ id: 1, name: '我的音乐' }] })
  fetchHandler = async () => json([row])
  await loadNetworkAudios('1')
  expect(useNetworkAudioStore.getState().entries['1'].audios?.[0]).toMatchObject({
    folderName: '我的音乐',
    filename: 'song.mp3',
    hash: 'a'.repeat(64),
    lyricsHash: 'b'.repeat(64)
  })
})

test('loading songs before the folder list resolves the real folder name before caching', async () => {
  useNetworkAudioStore.setState({ folders: [] })
  fetchHandler = async url =>
    new URL(url).pathname.endsWith('/folder/list') ? json([{ id: 1, name: '中文 歌单' }]) : json([row])
  await loadNetworkAudios('1')
  const audio = useNetworkAudioStore.getState().entries['1'].audios![0]
  expect(audio.folderName).toBe('中文 歌单')
  fetchHandler = async () => new Response('music')
  await playAndSave(audio)
  expect(JSON.parse([...diskEntries.keys()][0]).folderName).toBe('中文 歌单')
})
test('old folder requests cannot overwrite a new connection', async () => {
  let resolve!: (response: Response) => void
  let started!: () => void
  const ready = new Promise<void>(done => {
    started = done
  })
  fetchHandler = async () =>
    await new Promise<Response>(done => {
      resolve = done
      started()
    })
  const old = loadNetworkAudios('1')
  await ready
  useNetworkSettings.setState({ token: 'new' })
  fetchHandler = async () => json([{ ...row, name: 'new connection' }])
  await loadNetworkAudios('1')
  resolve(json([{ ...row, name: 'old connection' }]))
  await old
  expect(useNetworkAudioStore.getState().entries['1'].audios?.[0].name).toBe('new connection')
})
test('replacing the current network song keeps repeat-one and next on the refreshed hash', async () => {
  const rows = [row, { ...row, id: 2, name: 'second' }, { ...row, id: 3, name: 'third' }]
  const playlist = rows.map(toNetworkAudio)
  await playAndSave(playlist[1], { audioList: playlist, playlistFolderId: 1 })
  invalidateAudioCache(1, 'network')
  const downloads: string[] = []
  fetchHandler = async url => {
    if (audioListFolderId(url) === '1')
      return json(
        rows.map(audio => ({
          ...audio,
          hash: 'd'.repeat(64),
          lyricsHash: 'b'.repeat(64)
        }))
      )
    downloads.push(url)
    return new Response('new music')
  }
  await loadNetworkAudios('1')
  expect(useAudioStore.getState().currentAudioInfo?.link).toContain(
    '/2?kind=audio&hash=dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
  )
  useAppStore.setState({ playMode: 'repeat-one' })
  TestAudio.instance.listeners.get('ended')?.()
  await waitForPlayback(() => downloads.length === 1)
  expect(downloads[0]).toContain('/2?kind=audio&hash=dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd')
  useAppStore.setState({ playMode: 'sequence' })
  playNextAudio()
  await waitForPlayback(() => downloads.length === 2)
  expect(downloads[1]).toContain('/3?kind=audio&hash=dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd')
})

async function waitForPlayback(downloaded: () => boolean) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (downloaded() && useAudioStore.getState().playState === PlayState.Playing) return
    await Bun.sleep(1)
  }
  throw new Error('Playback did not finish loading')
}
test('local lists and playback do not request or wait for covers', async () => {
  prepareLocalRemoval()
  const commands: string[] = []
  localInvokeHook = async (command, args) => {
    commands.push(command)
    expect(args).toEqual({ folderId: 1 })
    if (command.endsWith('list_audios')) return [{ ...local, hasCover: true }]
    throw new Error(`Unexpected command: ${command}`)
  }
  await loadFolderAudios('1')
  expect(useLocalAudioStore.getState()['1']).toMatchObject({ loading: false, audios: [{ hasCover: true }] })
  await playAudio(useLocalAudioStore.getState()['1'].audios![0], { audioList: [local], playlistFolderId: 1 })
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  expect(commands).toEqual(['plugin:local-audio|list_audios'])
})

test('network audio exposes cover availability without embedding cover data', () => {
  const audio = toNetworkAudio({ ...row, coverMime: 'image/png' })
  expect(audio.hasCover).toBe(true)
  expect(audio.coverLink).toBe(
    'http://localhost:8787/api/audio/1?kind=cover&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  )
  expect(audio).not.toHaveProperty('cover')
  expect(toNetworkAudio(row).hasCover).toBe(false)
})

test('document URI playback and sync use indexed IDs and preserve the original filename and hashes', async () => {
  const song: AudioInfo = {
    ...local,
    id: 42,
    filename: '中文 原版.MP3',
    hasLyrics: true,
    link: 'content://provider/tree/opaque/document/unrelated%2F123',
    lrcLink: 'content://provider/tree/opaque/document/another%2F456'
  }
  const music = new Uint8Array([0, 255, 42])
  const lyrics = new TextEncoder().encode('[00:01]歌词')
  files.set(song.link, music)
  files.set(song.lrcLink, lyrics)
  useAppStore.setState({
    localFolderList: [{ id: 1, name: '音乐', link: 'content://provider/tree/opaque', scannedAt: 0 }]
  })
  useLocalAudioStore.setState({ '1': { audios: [song] } }, true)
  await playAudio(song)
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  expect(useAudioStore.getState().currentLrc).toBe('[00:01]歌词')
  fetchHandler = async (url, init) => {
    if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 1, name: '音乐' })
    if (new URL(url).pathname === '/api/upload/check')
      return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
    if (new URL(url).pathname === '/api/upload') {
      const data = JSON.parse(String(init.body))
      expect(data.filename).toBe('中文 原版.MP3')
      expect(data.hash).toBe(await fileHash(music))
      expect(JSON.stringify(data)).not.toContain('content://')
      return json({ id: null, unchanged: true, requiredFiles: [] })
    }
    return json([])
  }
  await syncLocalFolder('1')
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ skipped: 1, failures: [] })
  expect(localMediaRequests).toEqual([
    { command: 'plugin:local-audio|read_audio', audioId: 42 },
    { command: 'plugin:local-audio|read_lyrics', audioId: 42 },
    { command: 'plugin:local-audio|read_audio', audioId: 42 },
    { command: 'plugin:local-audio|read_lyrics', audioId: 42 },
    { command: 'plugin:local-audio|read_audio', audioId: 42 },
    { command: 'plugin:local-audio|read_lyrics', audioId: 42 }
  ])
})

test('annotation-only sync uses the indexed file and its own upload hash', async () => {
  prepareLocalRemoval()
  useLocalAudioStore.setState({ '1': { audios: [{ ...local, hasPsLyrics: true }] } })
  const content = '[00:03]大人(お(o)と(to)な(na))'
  const bytes = new TextEncoder().encode(content)
  files.set('ps:1', bytes)
  const psLyricsHash = await fileHash(bytes)
  const remote = toNetworkAudio(row)
  await playAndSave(remote)
  const uploads: string[] = []
  fetchHandler = async (url, init) => {
    const path = new URL(url).pathname
    if (path === '/api/folder') return json({ id: 1, name: '音乐' })
    if (path === '/api/upload/check') {
      expect(JSON.parse(String(init.body)).audios[0]).toMatchObject({ psLyricsHash, lyricsHash: null })
      return json([{ unchanged: false, supportsPsLyrics: true }])
    }
    if (path === '/api/upload') {
      expect(JSON.parse(String(init.body)).psLyricsHash).toBe(psLyricsHash)
      return json({ id: 'abc', unchanged: false, requiredFiles: ['psLyrics'] })
    }
    if (init.method === 'PUT') {
      expect(await new Response(init.body).text()).toBe(content)
      uploads.push(path)
    }
    return json([])
  }
  await syncLocalFolder('1')
  expect(uploads).toEqual(['/api/upload/abc/psLyrics'])
  expect(cachedMap.has(remote.link)).toBe(true)
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ succeeded: 1, failures: [] })
  files.delete('ps:1')
  await syncLocalFolder('1')
  expect(useNetworkAudioStore.getState().syncs['1'].failures).toHaveLength(1)
})

test('a legacy worker cannot silently skip a local annotation', async () => {
  prepareLocalRemoval()
  useLocalAudioStore.setState({ '1': { audios: [{ ...local, hasPsLyrics: true }] } })
  files.set('ps:1', new TextEncoder().encode('[00:03]example'))
  fetchHandler = async url =>
    new URL(url).pathname === '/api/folder' ? json({ id: 1, name: '音乐' }) : json([{ unchanged: true }])
  await syncLocalFolder('1')
  expect(useNetworkAudioStore.getState().syncs['1'].message).toContain('升级服务端')
  expect(useNetworkAudioStore.getState().syncs['1'].skipped).toBe(0)
})

test('local annotation playback preserves the original and respects the global preference', async () => {
  files.set('ps:1', new TextEncoder().encode('[00:42]大人(お(o)と(to)な(na))'))
  files.set(local.lrcLink, new TextEncoder().encode('[00:40]大人'))
  await playAudio({ ...local, hasLyrics: true, hasPsLyrics: true })
  expect(useAudioStore.getState()).toMatchObject({
    currentLrc: '[00:40]大人',
    currentPsLrc: '[00:42]大人(お(o)と(to)な(na))'
  })
  useAppStore.setState({ preferredLyricMode: 'reading' })
  await playAudio({ ...local, hasLyrics: true })
  expect(useAudioStore.getState().currentPsLrc).toBeUndefined()
  expect(useAppStore.getState().preferredLyricMode).toBe('reading')
  useAppStore.setState({ preferredLyricMode: 'original' })
})

test('a missing local annotation falls back and can be retried when replaying the same song', async () => {
  files.set(local.lrcLink, new TextEncoder().encode('[00:01]original'))
  const song = { ...local, hasLyrics: true, hasPsLyrics: true }
  await playAudio(song)
  expect(useAudioStore.getState().currentLrc).toBe('[00:01]original')
  expect(useAudioStore.getState().currentPsLrc).toBeUndefined()
  files.set('ps:1', new TextEncoder().encode('[00:02]annotation'))
  await playAudio(song)
  await Bun.sleep(0)
  expect(useAudioStore.getState().currentPsLrc).toBe('[00:02]annotation')
})

test('network annotations use the song folder and filename for both cache reads and writes', async () => {
  const { loadPsLyrics } = await import('../src/lib/ps-lyrics')
  const lyrics = '[00:01]annotation'
  const data = new TextEncoder().encode(lyrics)
  const hash = await fileHash(data)
  const remote = toNetworkAudio({ ...row, filename: '歌 名.live.MP3', psLyricsHash: hash })
  fetchHandler = async () => new Response(lyrics)
  expect(await loadPsLyrics(remote, new AbortController().signal)).toBe(lyrics)
  const key = { folderName: '我的音乐', filename: '歌 名.live.MP3', hash }
  expect(psCacheRequests).toEqual([{ key }, { key, data }])
})

test('a late network annotation cannot replace the next song, and a hash change reloads only lyrics', async () => {
  const old = '[00:03]old'
  const next = '[00:05]new'
  const song = { ...row, psLyricsHash: await fileHash(new TextEncoder().encode(old)) }
  const remote = toNetworkAudio(song)
  const ready = deferred<void>()
  const slow = deferred<Response>()
  let downloads = 0
  fetchHandler = async url => {
    const parsed = new URL(url)
    if (parsed.searchParams.get('kind') === 'psLyrics') {
      if (parsed.searchParams.get('hash') === song.psLyricsHash) {
        ready.resolve()
        return slow.promise
      }
      return new Response(next)
    }
    downloads++
    return new Response('music')
  }
  await playAudio(remote, { audioList: [remote], playlistFolderId: 1 })
  await ready.promise
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  const { updatePlaybackFolder } = await import('../src/store/audio-store')
  const loaded = deferred<void>()
  const unsubscribe = useAudioStore.subscribe(state => {
    if (state.currentPsLrc === next) loaded.resolve()
  })
  updatePlaybackFolder(1, 'network', [
    toNetworkAudio({ ...row, psLyricsHash: await fileHash(new TextEncoder().encode(next)) })
  ])
  await loaded.promise
  unsubscribe()
  expect(downloads).toBe(1)
  await playAudio(local)
  slow.resolve(new Response(old))
  await Bun.sleep(0)
  expect(useAudioStore.getState().currentPsLrc).toBeUndefined()
})

test('an unreadable indexed local lyric does not prevent audio playback', async () => {
  await playAudio({ ...local, hasLyrics: true })
  expect(useAudioStore.getState().playState).toBe(PlayState.Playing)
  expect(useAudioStore.getState().currentLrc).toBeUndefined()
})

test('sync uses current index, excludes local-only fields and continues after missing lyrics', async () => {
  useAppStore.setState({ localFolderList: [{ id: 1, name: 'music', link: 'C:/music', scannedAt: 0 }] })
  useLocalAudioStore.setState({
    '1': {
      audios: [
        { ...local, hasLyrics: true },
        { ...local, id: 2, scanError: 'warning' }
      ]
    }
  })
  let commits = 0
  fetchHandler = async (url, init) => {
    if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 1, name: 'music' })
    if (new URL(url).pathname === '/api/upload/check')
      return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
    if (new URL(url).pathname === '/api/upload') {
      const data = JSON.parse(String(init.body))
      expect(data).toMatchObject({ filename: 'song.mp3', name: 'song', title: 'Title', artist: 'Artist' })
      expect(data).not.toHaveProperty('scanError')
      expect(data).not.toHaveProperty('link')
      expect(data).not.toHaveProperty('id')
      return json({ id: 'upload', unchanged: false, requiredFiles: ['audio'] })
    }
    if (new URL(url).pathname.endsWith('/commit')) {
      commits++
      return json({ ok: true })
    }
    if (new URL(url).pathname.endsWith('/folder/list')) return json([{ id: 1, name: 'music' }])
    if (new URL(url).pathname.endsWith('/audio/list')) return json([row])
    return json({ ok: true })
  }
  await syncLocalFolder('1')
  expect(commits).toBe(1)
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ succeeded: 1, completed: 2, running: false })
  expect(useNetworkAudioStore.getState().syncs['1'].failures).toHaveLength(1)
})
test('sync skips unchanged songs and sends only files requested by the server', async () => {
  useAppStore.setState({ localFolderList: [{ id: 1, name: 'music', link: 'C:/music', scannedAt: 0 }] })
  useLocalAudioStore.setState({ '1': { audios: [local, { ...local, id: 2, name: 'second', hasLyrics: true }] } })
  files.set(local.lrcLink, new TextEncoder().encode('lyrics'))
  const writes: string[] = []
  let plans = 0
  fetchHandler = async (url, init) => {
    if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 1, name: 'music' })
    if (new URL(url).pathname === '/api/upload/check')
      return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
    if (new URL(url).pathname === '/api/upload') {
      const body = JSON.parse(String(init.body))
      expect(body.hash).toBe(await fileHash(new TextEncoder().encode('music')))
      plans++
      return plans === 1
        ? json({ id: null, unchanged: true, requiredFiles: [] })
        : json({ id: 'lyrics-update', unchanged: false, requiredFiles: ['lyrics'] })
    }
    if (init.method === 'PUT' || new URL(url).pathname.endsWith('/commit')) {
      writes.push(url)
      return json({ ok: true })
    }
    if (new URL(url).pathname.endsWith('/folder/list')) return json([{ id: 1, name: 'music' }])
    if (new URL(url).pathname.endsWith('/audio/list')) return json([row])
    throw new Error(`Unexpected request: ${url}`)
  }
  await syncLocalFolder('1')
  expect(writes).toEqual([
    'http://localhost:8787/api/upload/lyrics-update/lyrics?authToken=secret',
    'http://localhost:8787/api/upload/lyrics-update/commit?authToken=secret'
  ])
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({
    succeeded: 1,
    skipped: 1,
    completed: 2,
    failures: []
  })
})

test('sync reads indexed covers separately, hashes them and uploads only when requested', async () => {
  prepareLocalRemoval()
  useLocalAudioStore.setState({
    '1': { audios: [1, 2, 3].map(id => ({ ...local, id, hasCover: true })) }
  })
  const coverData = new Uint8Array([0, 128, 255])
  const coverRequests: unknown[] = []
  localInvokeHook = async (command, args) => {
    expect(command).toBe('plugin:local-audio|get_cover')
    coverRequests.push(args)
    return { mime: 'image/png', data: [...coverData] }
  }
  let plans = 0
  const writes: string[] = []
  fetchHandler = async (url, init) => {
    if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 1, name: '音乐' })
    if (new URL(url).pathname === '/api/upload/check')
      return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
    if (new URL(url).pathname === '/api/upload') {
      const data = JSON.parse(String(init.body))
      expect(data.coverMime).toBe('image/png')
      expect(data.hash).toBe(await fileHash(new TextEncoder().encode('music')))
      expect(data).not.toHaveProperty('hasCover')
      plans++
      return plans === 1
        ? json({ id: null, unchanged: true, requiredFiles: [] })
        : json({ id: `cover-${plans}`, unchanged: false, requiredFiles: plans === 2 ? [] : ['cover'] })
    }
    if (init.method === 'PUT') {
      writes.push(url)
      expect(new Uint8Array(await new Response(init.body).arrayBuffer())).toEqual(coverData)
      return json({ ok: true })
    }
    if (new URL(url).pathname.endsWith('/commit')) return json({ ok: true })
    if (new URL(url).pathname.endsWith('/folder/list')) return json([{ id: 1, name: '音乐' }])
    if (new URL(url).pathname.endsWith('/audio/list')) return json([row])
    throw new Error(`Unexpected request: ${url}`)
  }
  await syncLocalFolder('1')
  expect(coverRequests).toEqual([
    { audioId: 1 },
    { audioId: 2 },
    { audioId: 3 },
    { audioId: 1 },
    { audioId: 2 },
    { audioId: 3 }
  ])
  expect(writes).toEqual(['http://localhost:8787/api/upload/cover-3/cover?authToken=secret'])
  expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ succeeded: 2, skipped: 1, failures: [] })
})

for (const failure of ['missing', 'error'] as const) {
  test(`sync fails a song when its indexed cover is ${failure}, then continues without clearing the remote cover`, async () => {
    prepareLocalRemoval()
    useLocalAudioStore.setState({
      '1': {
        audios: [
          { ...local, hasCover: true },
          { ...local, id: 2 }
        ]
      }
    })
    let coverRequests = 0
    localInvokeHook = async (command, args) => {
      expect(command).toBe('plugin:local-audio|get_cover')
      expect(args).toEqual({ audioId: 1 })
      coverRequests++
      if (failure === 'error') throw new Error('封面读取失败')
      return null
    }
    let uploads = 0
    fetchHandler = async (url, init) => {
      if (new URL(url).pathname.endsWith('/folder') && init.method === 'POST') return json({ id: 1, name: '音乐' })
      if (new URL(url).pathname === '/api/upload/check')
        return json(JSON.parse(String(init.body)).audios.map(() => ({ unchanged: false })))
      if (new URL(url).pathname === '/api/upload') {
        const data = JSON.parse(String(init.body))
        expect(data.coverMime).toBeNull()
        expect(data.hash).toMatch(/^[a-f0-9]{64}$/)
        uploads++
        return json({ id: null, unchanged: true, requiredFiles: [] })
      }
      if (new URL(url).pathname.endsWith('/folder/list')) return json([{ id: 1, name: '音乐' }])
      if (new URL(url).pathname.endsWith('/audio/list')) return json([row])
      throw new Error(`Unexpected request: ${url}`)
    }
    await syncLocalFolder('1')
    expect(coverRequests).toBe(1)
    expect(uploads).toBe(1)
    expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({ completed: 2, succeeded: 0, skipped: 1 })
    expect(useNetworkAudioStore.getState().syncs['1'].failures).toHaveLength(1)
  })
}

test('API requests retain their connection snapshot while settings change', async () => {
  const requests: { url: string; token: string | null; signal?: AbortSignal | null }[] = []
  fetchHandler = async (url, init) => {
    requests.push({ url, token: new URL(url).searchParams.get('authToken'), signal: init.signal })
    return json([])
  }
  const oldSignal = connectionSignal()
  const old = networkApi.listFolders()
  useNetworkSettings.setState({ serverUrl: 'https://music.example', token: 'new-token' })
  await Promise.all([old, networkApi.listFolders()])
  expect(requests.map(({ url, token }) => ({ url, token }))).toEqual([
    { url: 'http://localhost:8787/api/folder/list?authToken=secret', token: 'secret' },
    { url: 'https://music.example/api/folder/list?authToken=new-token', token: 'new-token' }
  ])
  expect(oldSignal.aborted).toBe(true)
  expect(requests[0].signal?.aborted).toBe(true)
  expect(requests[1].signal?.aborted).toBe(false)
})

test('API requests abort on caller cancellation and connection changes', async () => {
  for (const changeConnection of [false, true]) {
    let started!: () => void
    const ready = new Promise<void>(done => {
      started = done
    })
    fetchHandler = async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
        started()
      })
    const controller = new AbortController()
    const request = changeConnection
      ? networkApi.listFolders()
      : networkApi.getAudio(
          'http://localhost:8787/api/audio/1?kind=audio&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          controller.signal
        )
    const result = request.catch(error => error)
    await ready
    if (changeConnection) useNetworkSettings.setState({ token: 'changed' })
    else controller.abort()
    expect(await result).toBeInstanceOf(DOMException)
  }
})

test('missing connection settings fail before sending a request', async () => {
  let calls = 0
  fetchHandler = async () => {
    calls++
    return json([])
  }
  for (const settings of [
    { serverUrl: '', token: 'secret' },
    { serverUrl: 'http://localhost:8787', token: '' }
  ]) {
    useNetworkSettings.setState(settings)
    await expect(networkApi.listFolders()).rejects.toMatchObject({
      status: 401,
      message: '请先在 App 设置中配置服务端地址和共享密钥'
    })
  }
  expect(calls).toBe(0)
})

test('API errors preserve status and text messages with a fallback for empty responses', async () => {
  fetchHandler = async () => new Response('密钥错误', { status: 401 })
  try {
    await networkApi.listFolders()
    throw new Error('Expected an HTTP error')
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({ status: 401, message: '密钥错误' })
  }
  fetchHandler = async () => new Response('服务端未配置密钥', { status: 503 })
  await expect(networkApi.listFolders()).rejects.toMatchObject({ status: 503, message: '服务端未配置密钥' })
  fetchHandler = async () => new Response('', { status: 500 })
  await expect(networkApi.listFolders()).rejects.toMatchObject({ status: 500, message: '网络请求失败 (500)' })
})

test('media APIs preserve content hashes and return audio bytes, lyrics text and cover blobs', async () => {
  const urls: string[] = []
  fetchHandler = async (url, init) => {
    urls.push(url)
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    expect(new URL(url).searchParams.get('authToken')).toBe('secret')
    const kind = new URL(url).searchParams.get('kind')
    return new Response(kind === 'lyrics' ? '[00:01]歌词' : new Uint8Array([0, 128, 255]), {
      headers: { 'Content-Type': kind === 'cover' ? 'image/png' : 'application/octet-stream' }
    })
  }
  const base = 'http://localhost:8787/api/audio/1'
  expect(
    new Uint8Array(
      await networkApi.getAudio(
        base + '?kind=audio&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      )
    )
  ).toEqual(new Uint8Array([0, 128, 255]))
  expect(
    await networkApi.getLyrics(
      base + '?kind=lyrics&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    )
  ).toBe('[00:01]歌词')
  const cover = await networkApi.getCover(
    base + '?kind=cover&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  )
  expect(cover.type).toBe('image/png')
  expect(new Uint8Array(await cover.arrayBuffer())).toEqual(new Uint8Array([0, 128, 255]))
  expect(urls).toEqual(
    ['audio', 'lyrics', 'cover'].map(kind => base + '?kind=' + kind + '&hash=' + 'a'.repeat(64) + '&authToken=secret')
  )
})

test('media APIs encode the current token and replace stale URL credentials without changing content hashes', async () => {
  const token = 'key+&= 中文'
  useNetworkSettings.setState({ token })
  const contentHash = 'a'.repeat(64)
  const query = new URLSearchParams({ hash: contentHash, authToken: 'old-token' })
  const requests: string[] = []
  fetchHandler = async url => {
    const parsed = new URL(url)
    expect(parsed.searchParams.getAll('authToken')).toEqual([token])
    expect(parsed.searchParams.get('hash')).toBe(contentHash)
    expect(url.split('?')).toHaveLength(2)
    requests.push(`${parsed.pathname}?kind=${parsed.searchParams.get('kind')}`)
    return new Response('music')
  }
  const base = 'http://localhost:8787/api/audio/1'
  await networkApi.getAudio(`${base}?kind=audio&${query}`)
  await networkApi.getLyrics(`${base}?kind=lyrics&${query}`)
  await networkApi.getCover(`${base}?kind=cover&${query}`)
  expect(requests).toEqual(['audio', 'lyrics', 'cover'].map(kind => `/api/audio/1?kind=${kind}`))
})

test('shared HTTP requests merge URL and explicit query parameters with the configured token', async () => {
  const { http } = await import('../src/api/http-client')
  fetchHandler = async url => {
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/folder/list')
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      existing: 'value',
      name: '中文 歌单',
      authToken: 'secret'
    })
    return json([])
  }
  await http.get('/folder/list?existing=value&name=old&authToken=stale', {
    query: { name: '中文 歌单', authToken: 'override' }
  })
})

test('media APIs reject stale server URLs without sending credentials', async () => {
  let calls = 0
  fetchHandler = async () => {
    calls++
    return new Response('music')
  }
  useNetworkSettings.setState({ serverUrl: 'https://music.example' })
  for (const request of [networkApi.getAudio, networkApi.getLyrics, networkApi.getCover]) {
    await expect(
      request(
        'http://localhost:8787/api/audio/1?kind=audio&hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      )
    ).rejects.toThrow('服务端地址已变更')
  }
  expect(calls).toBe(0)
})

test('upload APIs send JSON metadata and unmodified binary bodies', async () => {
  const bytes = new Uint8Array([0, 128, 255])
  fetchHandler = async (url, init) => {
    if (init.method === 'PUT') {
      expect(url).toBe('http://localhost:8787/api/upload/upload/audio?authToken=secret')
      expect(init.body).toBeInstanceOf(Blob)
      expect(new Uint8Array(await (init.body as Blob).arrayBuffer())).toEqual(bytes)
      expect(new Headers(init.headers).has('Content-Type')).toBe(false)
    } else {
      expect(new Headers(init.headers).get('Content-Type')).toContain('application/json')
      expect(JSON.parse(String(init.body))).toEqual({ name: '中文 歌单' })
    }
    return json({ ok: true })
  }
  await networkApi.createFolder('中文 歌单')
  await networkApi.uploadFile('upload', 'audio', new Blob([bytes]))
})

test('sync stops on authentication or service-unavailable errors', async () => {
  for (const status of [401, 503]) {
    useAppStore.setState({ localFolderList: [{ id: 1, name: 'music', link: 'C:/music', scannedAt: 0 }] })
    useLocalAudioStore.setState({ '1': { audios: [local, { ...local, id: 2 }] } })
    let uploads = 0
    fetchHandler = async url => {
      if (new URL(url).pathname.endsWith('/folder')) return json({ id: 1, name: 'music' })
      uploads++
      return new Response('停止同步', { status })
    }
    await syncLocalFolder('1')
    expect(uploads).toBe(1)
    expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({
      running: false,
      succeeded: 0,
      failures: [],
      message: 'HttpError: 停止同步'
    })
  }
})

test('lyrics changes reuse memory audio and refresh lyrics', async () => {
  const first = { ...toNetworkAudio({ ...row, hasLyrics: true }), folderName: '收藏' }
  let requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    return new Response(url.includes('lyrics') ? 'old lyrics' : 'music')
  }
  await playAndSave(first)
  requests = []
  fetchHandler = async url => {
    requests.push(url)
    return new Response('new lyrics')
  }
  const next = {
    ...toNetworkAudio({ ...row, hasLyrics: true, lyricsHash: 'e'.repeat(64) }),
    folderName: '收藏'
  }
  await playAndSave(next)
  expect(requests).toHaveLength(1)
  expect(requests.some(url => url.includes('?kind=audio&hash='))).toBe(false)
  expect(requests.some(url => url.includes('?kind=lyrics&hash='))).toBe(true)
  expect(useAudioStore.getState().currentLrc).toBe('new lyrics')
})
test('metadata-only changes reuse disk audio and lyrics after memory is cleared', async () => {
  const first = { ...toNetworkAudio({ ...row, hasLyrics: true }), folderName: '收藏' }
  fetchHandler = async url => new Response(url.includes('lyrics') ? 'lyrics' : 'music')
  await playAndSave(first)
  cachedMap.clear()
  const requests: string[] = []
  fetchHandler = async url => {
    requests.push(url)
    return new Response('unexpected')
  }
  await playAndSave({ ...first, title: 'new title' })
  expect(requests).toEqual([])
})

test('visible rows reuse a cover request until its hash or connection changes', async () => {
  const { getNetworkCover } = await import('../src/lib/network-cover')
  const calls: string[] = []
  fetchHandler = async url => {
    calls.push(url)
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } })
  }
  const base = 'http://localhost:8787/api/audio/910?kind=cover&hash='
  const audio = { id: 910, folderName: '我的音乐', filename: 'song.mp3' }
  const first = base + 'a'.repeat(64)
  await Promise.all([getNetworkCover(audio, first), getNetworkCover(audio, first)])
  await getNetworkCover(audio, first)
  expect(calls).toHaveLength(1)
  const next = base + 'b'.repeat(64)
  await getNetworkCover(audio, next)
  expect(calls).toHaveLength(2)
  useNetworkSettings.setState({ token: 'different-key' })
  await getNetworkCover(audio, next)
  expect(calls).toHaveLength(3)
})

for (const count of [3, 101]) {
  test(`batch comparison skips ${count} unchanged songs without creating uploads`, async () => {
    prepareLocalRemoval()
    useLocalAudioStore.setState({ '1': { audios: Array.from({ length: count }, (_, i) => ({ ...local, id: i + 1 })) } })
    const batches: number[] = []
    fetchHandler = async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/folder') return json({ id: 1, name: 'music' })
      if (path === '/api/upload/check') {
        const { audios } = JSON.parse(String(init.body))
        batches.push(audios.length)
        expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({
          phase: 'checking',
          currentAudioId: undefined
        })
        return json(audios.map(() => ({ unchanged: true })))
      }
      if (path === '/api/folder/list' || path === '/api/audio/list') return json([])
      throw new Error(`Unexpected request: ${url}`)
    }
    await syncLocalFolder('1')
    expect(batches).toEqual(count === 101 ? [100, 1] : [3])
    expect(useNetworkAudioStore.getState().syncs['1']).toMatchObject({
      completed: count,
      skipped: count,
      succeeded: 0,
      failures: [],
      running: false,
      currentAudioId: undefined,
      phase: undefined
    })
  })
}

for (const mode of ['failure', 'changed', 'connection'] as const) {
  test(`batch sync handles ${mode} and clears the current row`, async () => {
    prepareLocalRemoval()
    useLocalAudioStore.setState({ '1': { audios: [local] } })
    let uploads = 0
    fetchHandler = async url => {
      const path = new URL(url).pathname
      if (path === '/api/folder') return json({ id: 1, name: 'music' })
      if (path === '/api/upload/check') {
        if (mode === 'failure') return new Response('comparison failed', { status: 500 })
        if (mode === 'changed') files.set(local.link, new TextEncoder().encode('changed'))
        if (mode === 'connection') useNetworkSettings.setState({ token: 'changed' })
        return json([{ unchanged: false }])
      }
      if (path === '/api/upload') uploads++
      return json([])
    }
    await syncLocalFolder('1')
    expect(uploads).toBe(0)
    const sync = useNetworkAudioStore.getState().syncs['1']
    expect(sync).toMatchObject({ running: false, currentAudioId: undefined, phase: undefined })
    if (mode === 'changed') expect(sync.failures[0]).toContain('本地文件已变化')
    if (mode === 'failure') expect(sync.message).toContain('comparison failed')
  })
}
