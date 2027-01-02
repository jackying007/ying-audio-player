import { useEffect, useState } from 'react'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { isTauri } from '@tauri-apps/api/core'
import { confirm } from '@tauri-apps/plugin-dialog'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { FolderOpen, Languages, LoaderCircle, RefreshCw, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from 'cn'
import { PageLoading } from '@/components/page-loading'
import { AudioList, type AudioMenuTarget } from '@/routes/-shared/audio-list'
import { annotationLanguages, type AnnotationLanguage } from '@/lib/annotation'
import { isMobile } from '@/lib/platform'
import { syncLocalFolder, useNetworkAudioStore } from '@/store/network-audio-store'
import { useNetworkSettings } from '@/store/network-settings'
import { annotateSong, providerNames, useAnnotationJobs, useAnnotationSettings } from '@/store/annotation-store'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAudioStore } from '@/store/audio-store'
import { useAppStore } from '@/store/app-store'
import {
  loadFolderAudios,
  refreshFolder,
  playLocalAudio,
  removeLocalFolder,
  useLocalAudioStore
} from '@/store/local-audio-store'

export const Route = createFileRoute('/local/$folderId')({ component: LocalDetailPage })

function LocalDetailPage() {
  const { folderId } = Route.useParams()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const playbackError = useAudioStore(state => state.error)
  const folder = useAppStore(state => state.localFolderList.find(item => String(item.id) === folderId))
  const entry = useLocalAudioStore(state => state[folderId])
  const removing = useAppStore(state => state.removingFolderIds.includes(Number(folderId)))
  const busy = useAppStore(state => state.loading || state.importing)
  const [confirming, setConfirming] = useState(false)
  const [menuTarget, setMenuTarget] = useState<AudioMenuTarget>()
  const sync = useNetworkAudioStore(state => state.syncs[folderId])
  const configured = useNetworkSettings(state => !!state.serverUrl && !!state.token)

  useEffect(() => {
    void loadFolderAudios(folderId)
  }, [folderId])

  function handleRemove() {
    if (!folder || confirming || busy || removing || entry?.refreshing || sync?.running) return
    setConfirming(true)
    return confirm(
      `确定移除文件夹“${folder.name}”？仅移除导入记录和歌曲索引，磁盘原文件及已同步的云端歌曲会保留，可随时重新导入。`,
      { title: '删除本地文件夹', kind: 'warning', okLabel: '移除', cancelLabel: '取消' }
    )
      .then(async accepted => {
        if (!accepted || !(await removeLocalFolder(folder.id))) return
        if (router.state.location.pathname === `/local/${folder.id}`) {
          await navigate({ to: '/local', replace: true })
        }
      })
      .catch(error => toast.error(`移除失败：${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setConfirming(false))
  }

  if (!entry || (entry.loading && !entry.audios)) return <PageLoading />
  const audios = entry.audios
  return (
    <div className="h-full flex flex-col">
      <div className="p-3 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold truncate">{folder?.name ?? '本地音乐'}</h1>
          <p className="text-sm text-muted-foreground">{audios?.length ?? 0} 首歌曲 · 手动刷新更新列表</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={removing || entry.refreshing || entry.loading || sync?.running || !audios}
            onClick={() => refreshFolder(folderId)}
          >
            <RefreshCw className={cn('size-4', entry.refreshing && 'animate-spin')} />
            刷新
          </Button>
          {configured ? (
            <Button
              variant="outline"
              size="sm"
              disabled={removing || entry.refreshing || entry.loading || sync?.running || !audios?.length}
              onClick={() => void syncLocalFolder(folderId)}
            >
              <Upload className="size-4" />
              {sync?.running ? '同步中' : '同步'}
            </Button>
          ) : (
            <Button variant="outline" size="sm" asChild>
              <Link to="/settings">
                <Upload className="size-4" />
                同步设置
              </Link>
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            title="移除导入记录，保留原文件"
            disabled={!folder || busy || removing || entry.refreshing || sync?.running || confirming}
            onClick={() => void handleRemove()}
          >
            {removing ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            删除
          </Button>
        </div>
      </div>
      {sync && (
        <div className="px-3 pb-2 text-sm" aria-live="polite">
          {sync.running ? (
            <p>
              {sync.phase === 'hashing' ? '正在计算 hash' : sync.phase === 'checking' ? '正在批量比较' : '正在同步'}{' '}
              {sync.completed}/{sync.total} 首，成功 {sync.succeeded} 首，跳过 {sync.skipped} 首
            </p>
          ) : (
            <p>{sync.message}</p>
          )}
          {!!sync.failures.length && (
            <details>
              <summary className="cursor-pointer text-destructive">{sync.failures.length} 首同步失败</summary>
              <ul className="max-h-40 overflow-auto break-all">
                {sync.failures.map((failure, index) => (
                  <li key={index}>{failure}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {entry.error && (
        <div role="alert" className="p-3 pb-0 flex items-center gap-3 text-sm text-destructive">
          <span>{entry.error}</span>
          <Button
            variant="destructive"
            size="sm"
            disabled={removing || entry.loading || entry.refreshing || sync?.running}
            onClick={() => (audios ? refreshFolder(folderId) : loadFolderAudios(folderId))}
          >
            重试
          </Button>
        </div>
      )}
      {playbackError && (
        <p role="alert" className="p-3 pb-0 text-sm text-destructive">
          {playbackError}
        </p>
      )}
      {!!entry.warnings?.length && (
        <details className="p-3 text-sm">
          <summary className="cursor-pointer">{entry.warnings.length} 个文件的部分信息无法读取</summary>
          <ul className="max-h-40 overflow-auto break-all">
            {entry.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
      {!!audios?.length && (
        <AudioList
          syncingAudioId={sync?.running ? sync.currentAudioId : undefined}
          audios={audios}
          onPlay={audio => playLocalAudio(audio, folderId)}
          onRowContextMenu={isTauri() && !isMobile ? setMenuTarget : undefined}
        />
      )}
      {menuTarget && audios?.includes(menuTarget.audio) && menuTarget.audio.source !== 'network' && (
        <LocalAudioMenu target={menuTarget} onClose={() => setMenuTarget(undefined)} />
      )}
    </div>
  )
}

function LocalAudioMenu({ target, onClose }: { target: AudioMenuTarget; onClose: () => void }) {
  const { id, name } = target.audio
  const navigate = Route.useNavigate()
  const running = useAnnotationJobs(jobs => jobs.get(id))

  async function annotate(language: AnnotationLanguage) {
    const label = annotationLanguages[language]
    const provider = useAnnotationSettings.getState().provider
    const progress = toast.loading(`正在使用 ${providerNames[provider]} 为「${name}」标注${label}罗马音`)
    try {
      const filename = await annotateSong(id, language, file =>
        confirm(`「${file}」已存在。将从原歌词重新生成${label}罗马音，成功后覆盖整份标注，包括其他语言和手工标注。`, {
          title: '覆盖标注歌词',
          kind: 'warning',
          okLabel: '重新生成',
          cancelLabel: '取消'
        })
      )
      if (filename) {
        await loadFolderAudios(String(target.audio.folderId))
        toast.success(`已保存「${filename}」`, { id: progress })
      } else toast.dismiss(progress)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      toast.error(`标注失败：${message}`, {
        id: progress,
        duration: 8000,
        action: /Codex|DeepSeek/.test(message)
          ? { label: '打开设置', onClick: () => void navigate({ to: '/settings', hash: 'codex' }) }
          : undefined
      })
    }
  }

  async function reveal() {
    try {
      await revealItemInDir(target.audio.link)
    } catch {
      toast.error('无法打开文件所在位置，请检查文件是否存在并刷新本地列表')
    }
  }

  return (
    <DropdownMenu open modal={false} onOpenChange={onClose}>
      <DropdownMenuTrigger
        disabled
        aria-label={target.audio.name}
        className="pointer-events-none fixed size-0 opacity-0"
        style={{ left: target.x, top: target.y }}
      />
      <DropdownMenuContent className="w-max" collisionPadding={8}>
        <DropdownMenuItem
          // Prevent Radix from selecting an item on right-button release.
          onPointerUp={event => {
            if (event.button === 2) event.preventDefault()
          }}
          onSelect={reveal}
        >
          <FolderOpen />
          打开文件所在位置
        </DropdownMenuItem>
        {(['ja', 'ko'] as const).map(language => (
          <DropdownMenuItem
            key={language}
            disabled={!!running}
            onPointerUp={event => {
              if (event.button === 2) event.preventDefault()
            }}
            onSelect={() => annotate(language)}
          >
            {running === language ? <LoaderCircle className="animate-spin" /> : <Languages />}
            {annotationLanguages[language]}罗马音标注{running === language && '中…'}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
