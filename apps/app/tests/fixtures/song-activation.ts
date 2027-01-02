import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { Children, type ReactElement } from 'react'
import type { AudioMenuTarget } from '../../src/routes/-shared/audio-list'
import type { AudioInfo } from '../../src/store/audio-store'

const platform = process.argv[2]
Object.defineProperty(globalThis, 'isTauri', { value: platform !== 'browser' })
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: platform === 'ios' ? 'iPhone' : platform === 'android' ? 'Android' : 'Windows' }
})
mock.module('../../src/store/audio-store', () => ({
  useAudioStore: () => undefined,
  PlayState: { Playing: 1 }
}))
mock.module('../../src/routes/-shared/audio-cover', () => ({ AudioCover: () => null }))
const reveal = mock(async (_path: string) => {})
const showError = mock((_message: string, _options?: { action?: { onClick: () => void } }) => {})
const navigate = mock((_options: { to: string; hash: string }) => {})
const loading = mock((_message: string) => {})
mock.module('@tauri-apps/plugin-opener', () => ({ revealItemInDir: reveal }))
mock.module('sonner', () => ({ toast: { error: showError, loading, success: mock() } }))
const annotate = mock(async (_id: number, _language: string) => '另一首 歌.ps.lrc')
mock.module('../../src/store/annotation-store', () => ({
  annotateSong: annotate,
  useAnnotationJobs: () => undefined,
  useAnnotationSettings: { getState: () => ({ provider: 'deepseek' }) },
  providerNames: { deepseek: 'DeepSeek Harness' }
}))

const { AudioList } = await import('../../src/routes/-shared/audio-list')
const song = { id: 1, link: 'song', name: '歌曲', durationMs: null, fileSize: null } as AudioInfo
const played: AudioInfo[] = []
const list = AudioList({ audios: [song], onPlay: audio => played.push(audio) })
const [, row] = Children.toArray(list.props.children) as ReactElement<{
  onClick?: () => void
  onContextMenu?: () => void
  onDoubleClick?: () => void
}>[]

assert.equal(row.props.onClick, undefined)
assert.equal(row.props.onContextMenu, undefined)
row.props.onDoubleClick?.()
assert.deepEqual(played, [song])

const other = { ...song, id: 2, link: 'D:/音乐/另一首 歌.MP3' }
let target: AudioMenuTarget | undefined
const react = await import('react')
mock.module('react', () => ({
  ...react,
  useEffect: () => {},
  useState: (initial: unknown) =>
    initial === undefined
      ? [
          target,
          (next?: AudioMenuTarget) => {
            target = next
          }
        ]
      : [initial, () => {}]
}))
mock.module('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    options,
    useParams: () => ({ folderId: '1' }),
    useNavigate: () => navigate
  }),
  useRouter: () => ({}),
  Link: 'a'
}))
mock.module('../../src/store/app-store', () => ({ useAppStore: () => undefined }))
mock.module('../../src/store/network-settings', () => ({ useNetworkSettings: () => false }))
mock.module('../../src/store/network-audio-store', () => ({
  useNetworkAudioStore: () => undefined,
  syncLocalFolder: mock()
}))
mock.module('../../src/store/local-audio-store', () => ({
  useLocalAudioStore: () => ({ audios: [song, other] }),
  loadFolderAudios: mock(),
  refreshFolder: mock(),
  removeLocalFolder: mock(),
  playLocalAudio: (audio: AudioInfo) => played.push(audio)
}))
// Load the route with the mocked router, outside the generated application route tree.
const routePath = '../../src/routes/local/$folderId'
const { Route } = await import(routePath)
const renderPage = Route.options.component as () => ReactElement<{ children: ReactElement[] }>
const listElement = renderPage().props.children.find(element => element?.type === AudioList) as ReactElement<
  Parameters<typeof AudioList>[0]
>
assert.ok(listElement)
assert.equal(!!listElement.props.onRowContextMenu, platform === 'desktop')

if (platform === 'desktop') {
  const local = AudioList(listElement.props)
  const rows = Children.toArray(local.props.children) as ReactElement<{
    onPointerDown?: () => void
    onContextMenu: (event: Event) => void
    onDoubleClick: () => void
  }>[]
  assert.equal(rows[2].props.onPointerDown, undefined)
  const click = Object.assign(new Event('contextmenu', { cancelable: true }), { button: 2, clientX: 80, clientY: 50 })
  rows[2].props.onContextMenu(click)
  assert.ok(click.defaultPrevented)
  assert.deepEqual(target, { audio: other, x: 80, y: 50 })
  const children = renderPage().props.children
  const menuElement = children[children.length - 1]
  assert.ok(menuElement && typeof menuElement.type === 'function')
  const menu = (menuElement.type as (props: unknown) => ReturnType<typeof AudioList>)(menuElement.props)
  const [item, [annotation, korean]] = menu.props.children[1].props.children
  for (const option of [annotation, korean]) {
    const annotationRelease = Object.assign(new Event('pointerup', { cancelable: true }), { button: 2 })
    option.props.onPointerUp(annotationRelease)
    assert.ok(annotationRelease.defaultPrevented)
  }
  assert.equal(annotate.mock.calls.length, 0)
  await annotation.props.onSelect()
  await korean.props.onSelect()
  assert.deepEqual(
    annotate.mock.calls.map(([id, language]) => [id, language]),
    [
      [other.id, 'ja'],
      [other.id, 'ko']
    ]
  )
  const release = Object.assign(new Event('pointerup', { cancelable: true }), { button: 2 })
  item.props.onPointerUp(release)
  assert.ok(release.defaultPrevented)
  assert.equal(reveal.mock.calls.length, 0)
  await item.props.onSelect()
  assert.deepEqual(reveal.mock.calls, [[other.link]])
  assert.equal(showError.mock.calls.length, 0)
  reveal.mockRejectedValueOnce(new Error('file missing'))
  await item.props.onSelect()
  assert.match(showError.mock.calls[0][0], /刷新本地列表/)
  annotate.mockRejectedValueOnce('未找到 Codex CLI')
  await annotation.props.onSelect()
  showError.mock.calls[1][1]?.action?.onClick()
  assert.deepEqual(navigate.mock.calls, [[{ to: '/settings', hash: 'codex' }]])
  assert.match(loading.mock.calls[0][0], /DeepSeek Harness/)
  annotate.mockRejectedValueOnce('请在 DeepSeek Harness 中登录')
  await korean.props.onSelect()
  showError.mock.calls[2][1]?.action?.onClick()
  assert.equal(navigate.mock.calls.length, 2)
  assert.deepEqual(played, [song])
  rows[2].props.onDoubleClick()
  assert.deepEqual(played, [song, other])
  menu.props.onOpenChange(false)
  assert.equal(target, undefined)
}
