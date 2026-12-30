import { useEffect } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { LoadingBar } from '@/components/ui/loading-bar'
import { releasesUrl } from '@/lib/app-update'
import { appUpdate } from '@/store/update-store'

const useUpdate = appUpdate.store

export function UpdateSettings() {
  const { step, build, update, received, error } = useUpdate()
  useEffect(() => {
    void appUpdate.loadBuild()
  }, [])
  if (build?.target.startsWith('linux-')) return null
  const asset = update?.asset
  const downloading = step === 'downloading' || step === 'cancelling'
  const ready = step === 'ready' || step === 'permission'
  const desktop = build?.target.startsWith('macos-') || build?.target.startsWith('windows-')
  const checking = step === 'checking'
  const restarting = step === 'restarting'
  const installLabel = desktop ? '安装并重启' : step === 'permission' ? '继续安装' : '安装更新'
  const pendingLabel = desktop ? '正在安装…' : '正在打开…'
  return (
    <section className="space-y-4 border-t pt-6 text-sm" aria-labelledby="update-heading">
      <h2 id="update-heading" className="text-base font-semibold">
        应用更新
      </h2>
      <div className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">当前版本</span>
          <span className="text-muted-foreground">{build ? 'v' + build.version : '—'}</span>
          <span role="status">
            {step === 'current' && <Badge variant="secondary">已是最新版本</Badge>}
            {update && <Badge variant="secondary">发现新版 v{update.version}</Badge>}
          </span>
          <Button
            className="ml-auto"
            variant="outline"
            size="sm"
            disabled={checking || downloading || ready || step === 'installing' || restarting}
            onClick={() => void appUpdate.check()}
          >
            <RefreshCw className={checking ? 'animate-spin' : undefined} />
            {checking ? '正在检查…' : '检查更新'}
          </Button>
        </div>
        {update && (
          <div className="space-y-1">
            <h3 className="font-medium">更新日志</h3>
            <p className="max-h-48 select-text overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {update.notes || '此版本未提供更新日志。'}
            </p>
            {update.warning && <p role="status">{update.warning}</p>}
          </div>
        )}
        {downloading && asset && (
          <div className="space-y-2">
            <span>
              {step === 'cancelling'
                ? '正在取消…'
                : received === asset.size
                  ? '正在校验…'
                  : '正在下载 ' + Math.floor((received * 100) / asset.size) + '%'}
            </span>
            <LoadingBar label="安装包下载进度" value={received / asset.size} className="h-1 rounded-full" />
          </div>
        )}
        {ready && (
          <p role="status" className="text-muted-foreground">
            {step === 'permission'
              ? '请允许此来源安装应用，返回后点击「继续安装」。'
              : desktop
                ? '校验通过。安装时会停止播放，替换当前应用并自动重启。'
                : '校验通过。请在系统安装器中确认更新。'}
          </p>
        )}
        {restarting && <p role="status">正在重启播放器…</p>}
        {error && (
          <p className="text-destructive wrap-anywhere" role="alert">
            {error}
          </p>
        )}
        {(update || error) && (
          <div className="flex flex-wrap items-center gap-2">
            {asset && step === 'available' && (
              <Button size="sm" onClick={() => void appUpdate.download()}>
                <Download />
                {error ? '重新下载' : '下载更新'} · {(asset.size / 1048576).toFixed(1)} MiB
              </Button>
            )}
            {(ready || step === 'installing') && (
              <Button size="sm" disabled={!ready} onClick={() => void appUpdate.install()}>
                {ready ? installLabel : pendingLabel}
              </Button>
            )}
            {(downloading || ready) && (
              <Button
                size="sm"
                variant="outline"
                disabled={step === 'cancelling'}
                onClick={() => void appUpdate.cancel()}
              >
                {ready ? '放弃安装' : '取消下载'}
              </Button>
            )}
            <Button
              size="sm"
              variant={asset ? 'ghost' : 'outline'}
              onClick={() =>
                void openUrl(update?.url ?? releasesUrl).catch(() => toast.error('无法打开 GitHub 发布页'))
              }
            >
              <ExternalLink />
              查看发布页
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}
