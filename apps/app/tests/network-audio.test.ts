import { fileHash } from '../src/lib/file-hash'
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test'
const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  }
})
const files = new Map<string, Uint8Array>()
let localInvokeHook: ((command: string, input: unknown) => Promise<unknown>) | undefined
const localMediaRequests: { command: string; audioId: number }[] = []
const covers: unknown[] = []
const controls: unknown[] = []
let revision = 0
mock.module('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  transformCallback: () => 0,
  invoke: async (command: string, input: Record<string, unknown>) => {
    if (command === 'plugin:native-playback|load_cover') {
      covers.push(input)
      return [1, 2, 3]
    }
    if (command === 'plugin:native-playback|control') {
      const request = input.command as {
        kind: string
        audio: AudioInfo
        playlist?: { audioList: AudioInfo[]; playlistFolderId?: number }
      }
      controls.push(request)
      if (request.kind !== 'play') return null
      return {
        revision: ++revision,
        generation: revision,
        state: 'playing',
        currentAudioInfo: request.audio,
        audioList: request.playlist?.audioList ?? [request.audio],
        playlistFolderId: request.playlist?.playlistFolderId,
        currentTime: 0,
        isLoading: false
      }
    }
    if (command === 'plugin:local-audio|read_audio' || command === 'plugin:local-audio|read_lyrics') {
      const { audioId } = input as unknown as { audioId: number }
      localMediaRequests.push({ command, audioId })
      const current = useAudioStore.getState().currentAudioInfo
      const indexed = Object.values(useLocalAudioStore.getState())
        .flatMap(entry => entry.audios ?? [])
        .find(audio => audio.id === audioId)
      const audio = current?.source !== 'network' && current?.id === audioId ? current : (indexed ?? local)
      const annotated = 'annotated' in input && input.annotated
      const bytes = files.get(annotated ? 'ps:' + audioId : command.endsWith('read_audio') ? audio.link : audio.lrcLink)
      if (!bytes) throw new Error('missing indexed file')
      return bytes.slice().buffer
    }
    if (command.startsWith('plugin:local-audio|') && localInvokeHook) return localInvokeHook(command, input)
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
const { playAudio, useAudioStore, PlayState } = await import('../src/store/audio-store')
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
  useAppStore.setState({
    playMode: 'sequence',
    removingFolderIds: [],
    importing: false,
    loading: false,
    localFolderList: []
  })
  localInvokeHook = undefined
  localMediaRequests.length = 0
  useNetworkSettings.setState({ serverUrl: '', token: '' })
  useNetworkSettings.setState({ serverUrl: 'http://localhost:8787', token: 'secret' })
  files.clear()
  covers.length = 0
  controls.length = 0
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
  expect(requests.every(url => audioListFolderId(url) !== null)).toBe(true)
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

test('removing a local folder clears its index state, and requests native queue removal', async () => {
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
  await Bun.sleep(0)
  expect(controls[controls.length - 1]).toEqual({ kind: 'removeFolder', source: 'local', folderId: 1 })
})

test('deleting a network folder clears its list and requests native removal without deleting local files', async () => {
  const remote = toNetworkAudio(row)
  await playAudio(remote, { audioList: [remote, local], playlistFolderId: 1 })
  useNetworkAudioStore.setState({ entries: { '1': { audios: [remote], loading: false } } })
  fetchHandler = async (url, init) => {
    expect(url).toBe('http://localhost:8787/api/folder/1?authToken=secret')
    expect(init.method).toBe('DELETE')
    return json({ ok: true })
  }
  expect(await removeNetworkFolder(1)).toBe(true)
  expect(useNetworkAudioStore.getState().folders).toEqual([])
  expect(useNetworkAudioStore.getState().entries['1']).toBeUndefined()
  await Bun.sleep(0)
  expect(controls[controls.length - 1]).toEqual({ kind: 'removeFolder', source: 'network', folderId: 1 })
  expect(files.has(local.link)).toBe(true)
})

test('failed network deletion preserves playback and lists and permits a retry', async () => {
  const remote = toNetworkAudio(row)
  await playAudio(remote, { audioList: [remote], playlistFolderId: 1 })
  useNetworkAudioStore.setState({ entries: { '1': { audios: [remote], loading: false } } })
  const before = useAudioStore.getState()
  fetchHandler = async () => new Response('密钥错误', { status: 401 })
  await expect(removeNetworkFolder(1)).rejects.toMatchObject({ status: 401, message: '密钥错误' })
  expect(useNetworkAudioStore.getState().folders).toHaveLength(1)
  expect(useNetworkAudioStore.getState().entries['1'].audios).toEqual([remote])
  expect(useNetworkAudioStore.getState().removingFolders).toEqual([])
  expect(useAudioStore.getState()).toBe(before)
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

test('late folder listing cannot restore a removed folder', async () => {
  prepareLocalRemoval()
  const listing = deferred<AudioInfo[]>()
  localInvokeHook = async command => (command.endsWith('list_audios') ? listing.promise : undefined)
  const load = loadFolderAudios('1')
  await removeLocalFolder(1)
  listing.resolve([local])
  await load
  expect(useLocalAudioStore.getState()['1']).toBeUndefined()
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
  useNetworkAudioStore.setState({ syncs: { '1': syncState(false), '2': syncState(false) } })
  await removeLocalFolder(1)
  expect(useAudioStore.getState().currentAudioInfo).toBe(current)
  expect(useNetworkAudioStore.getState().syncs['1']).toBeUndefined()
  expect(useNetworkAudioStore.getState().syncs['2']).toBeDefined()
  expect(useNetworkAudioStore.getState().folders).toHaveLength(1)
})

test('settings normalize origins and reject credentials or API paths', () => {
  expect(normalizeServerUrl(' http://localhost:8787/ ')).toBe('http://localhost:8787')
  expect(() => normalizeServerUrl('https://user:password@example.com')).toThrow()
  expect(() => normalizeServerUrl('http://localhost:8787/api')).toThrow()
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
  await playAudio(audio)
  expect(controls[controls.length - 1]).toMatchObject({ kind: 'play', audio: { folderName: '中文 歌单' } })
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

test('native media links use the version of each resource and omit credentials', () => {
  const psLyricsHash = 'c'.repeat(64)
  const audio = toNetworkAudio({ ...row, coverMime: 'image/png', psLyricsHash })
  const base = 'http://localhost:8787/api/audio/1?kind='
  expect(audio.link).toBe(base + 'audio&hash=' + row.hash)
  expect(audio.lrcLink).toBe(base + 'lyrics&hash=' + row.lyricsHash)
  expect(audio.psLrcLink).toBe(base + 'psLyrics&hash=' + psLyricsHash)
  expect(audio.hasCover).toBe(true)
  expect(audio.coverLink).toBe(base + 'cover&hash=' + row.hash)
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
  expect(controls[controls.length - 1]).toMatchObject({ kind: 'play', audio: { id: 42 } })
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
    { command: 'plugin:local-audio|read_lyrics', audioId: 42 }
  ])
})

test('annotation-only sync uses the indexed file and its own upload hash', async () => {
  prepareLocalRemoval()
  useLocalAudioStore.setState({ '1': { audios: [{ ...local, hasPsLyrics: true }] } })
  const content = '[00:03]大人(お(o)と(to)な(na))\n[00:06]한(han)국(gu)어(geo)'
  const bytes = new TextEncoder().encode(content)
  files.set('ps:1', bytes)
  const psLyricsHash = await fileHash(bytes)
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
    const request = changeConnection ? networkApi.listFolders() : networkApi.createFolder('测试', controller.signal)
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

test('folder removal drops only its own covers and ignores a late result', async () => {
  const { getNetworkCover, clearFolderCovers } = await import('../src/lib/network-cover')
  const audio = toNetworkAudio({ ...row, coverMime: 'image/png' })
  const other = { ...audio, folderId: 10 }
  const link = audio.coverLink!
  await getNetworkCover(audio, link)
  await getNetworkCover(other, link)
  fetchHandler = async () => json({ ok: true })
  expect(await removeNetworkFolder(audio.folderId)).toBe(true)
  await getNetworkCover(other, link)
  expect(covers).toHaveLength(2)
  const late = getNetworkCover(audio, link)
  clearFolderCovers(audio.folderId)
  const fresh = getNetworkCover(audio, link)
  expect(await late).not.toBe(await fresh)
  expect(await getNetworkCover(audio, link)).toBe(await fresh)
  expect(covers).toHaveLength(4)
})

test('visible rows reuse a cover request until its hash or connection changes', async () => {
  const { getNetworkCover } = await import('../src/lib/network-cover')
  const base = 'http://localhost:8787/api/audio/910?kind=cover&hash='
  const audio = { id: 910, folderId: 1, folderName: '我的音乐', filename: 'song.mp3' }
  const first = base + 'a'.repeat(64)
  await Promise.all([getNetworkCover(audio, first), getNetworkCover(audio, first)])
  await getNetworkCover(audio, first)
  expect(covers).toHaveLength(1)
  expect(covers[0]).toMatchObject({ song: audio, coverLink: first })
  const next = base + 'b'.repeat(64)
  await getNetworkCover(audio, next)
  expect(covers).toHaveLength(2)
  useNetworkSettings.setState({ token: 'different-key' })
  await getNetworkCover(audio, next)
  expect(covers).toHaveLength(3)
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
