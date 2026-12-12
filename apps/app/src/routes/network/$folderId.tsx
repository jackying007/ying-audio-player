import { useEffect, useState } from 'react'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { confirm } from '@tauri-apps/plugin-dialog'
import { LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from 'cn'
import { connectionSignal } from '@/api'
import { AudioList } from '@/routes/-shared/audio-list'
import { Button } from '@/components/ui/button'
import { PageLoading } from '@/components/page-loading'
import {
  loadNetworkAudios,
  playNetworkAudio,
  removeNetworkFolder,
  useNetworkAudioStore
} from '@/store/network-audio-store'
import { useAppStore } from '@/store/app-store'
import { useNetworkSettings } from '@/store/network-settings'
import { useAudioStore } from '@/store/audio-store'

export const Route = createFileRoute('/network/$folderId')({ component: NetworkFolderPage })
function NetworkFolderPage() {
  const { folderId } = Route.useParams()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const folder = useNetworkAudioStore(state => state.folders.find(item => String(item.id) === folderId))
  const entry = useNetworkAudioStore(state => state.entries[folderId])
  const localFolders = useAppStore(state => state.localFolderList)
  const syncing = useNetworkAudioStore(state =>
    localFolders.some(local => local.name === folder?.name && state.syncs[String(local.id)]?.running)
  )
  const removing = useNetworkAudioStore(state => state.removingFolders.some(item => String(item.id) === folderId))
  const [confirming, setConfirming] = useState(false)
  const serverUrl = useNetworkSettings(state => state.serverUrl)
  const token = useNetworkSettings(state => state.token)
  const error = useAudioStore(state => state.error)
  useEffect(() => {
    if (serverUrl && token) void loadNetworkAudios(folderId)
  }, [folderId, serverUrl, token])

  async function handleRemove() {
    if (!folder || confirming || removing || syncing) return
    const signal = connectionSignal()
    setConfirming(true)
    try {
      const accepted = await confirm(
        `确定删除网络文件夹“${folder.name}”？云端文件夹及其中全部音频、歌词、封面和上传暂存资源将被删除，无法恢复。本地原始文件和已下载的磁盘缓存会保留。`,
        { title: '删除网络文件夹', kind: 'warning', okLabel: '删除', cancelLabel: '取消' }
      )
      if (!accepted || signal.aborted || !(await removeNetworkFolder(folder.id))) return
      if (router.state.location.pathname === `/network/${folder.id}`) {
        await navigate({ to: '/network', replace: true })
      }
    } catch (error) {
      toast.error(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setConfirming(false)
    }
  }

  if (!serverUrl || !token)
    return (
      <p className="p-4">
        请先在{' '}
        <Link to="/settings" className="underline">
          App 设置
        </Link>{' '}
        中配置服务端。
      </p>
    )
  if (!entry || (entry.loading && !entry.audios)) return <PageLoading />
  return (
    <div className="h-full flex flex-col">
      <div className="p-3 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold truncate">{folder?.name ?? '网络音乐'}</h1>
          <p className="text-sm text-muted-foreground">{entry.audios?.length ?? 0} 首歌曲</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={removing || entry.loading}
            onClick={() => void loadNetworkAudios(folderId)}
          >
            <RefreshCw className={cn('size-4', entry.loading && 'animate-spin')} />
            刷新
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            title="删除云端文件夹及全部资源"
            disabled={!folder || removing || syncing || confirming}
            onClick={() => void handleRemove()}
          >
            {removing ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            删除
          </Button>
        </div>
      </div>
      {entry.error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {entry.error}
        </p>
      )}
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {entry.audios?.length ? (
        <AudioList audios={entry.audios} onPlay={audio => playNetworkAudio(audio, folderId)} />
      ) : (
        !entry.error && <p className="p-3 text-sm text-muted-foreground">暂无歌曲，请从本地文件夹同步</p>
      )}
    </div>
  )
}
