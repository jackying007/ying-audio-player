import { useEffect, useState } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Check, ChevronDown, CircleCheck, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { checkCodex, useAnnotationSettings, useCodexStatus } from '@/store/annotation-store'

const installGuide = 'https://developers.openai.com/codex/cli/'
const labels = {
  missing: '未找到 Codex CLI',
  broken: '无法运行 Codex CLI',
  incompatible: '请更新 Codex CLI',
  signedOut: '需要使用 ChatGPT 登录',
  ready: 'ChatGPT 已登录'
}

export function CodexSettings() {
  const { status, pending, error } = useCodexStatus()
  useEffect(() => {
    void checkCodex()
  }, [])

  const ready = status?.state === 'ready'
  const signingIn = pending === 'login'
  return (
    <section id="codex" className="space-y-4 border-t pt-6 text-sm" aria-labelledby="codex-heading">
      <div className="space-y-1">
        <h2 id="codex-heading" className="text-base font-semibold">
          罗马音标注
        </h2>
        <p className="text-muted-foreground">
          右键本地歌曲，选择日语或韩语罗马音标注。两种语言共用以下设置。本机 Codex CLI
          会将整份歌词发送给所选模型，使用当前 ChatGPT 账号的 Codex 额度。
        </p>
      </div>
      <div className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Codex CLI</span>
          {status?.version && <span className="text-muted-foreground">{status.version}</span>}
          <span role="status">
            {pending || !status ? (
              <Badge variant="secondary">
                {pending && <LoaderCircle className="animate-spin" />}
                {signingIn ? '等待浏览器登录' : error ? '检测失败' : '正在检测'}
              </Badge>
            ) : (
              <Badge variant={ready ? 'secondary' : 'outline'}>
                {ready && <CircleCheck className="text-emerald-600 dark:text-emerald-400" />}
                {labels[status.state]}
              </Badge>
            )}
          </span>
          <Button
            className="ml-auto"
            size="sm"
            variant="outline"
            disabled={!!pending}
            onClick={() => void checkCodex()}
          >
            <RefreshCw />
            重新检测
          </Button>
        </div>
        {status?.state === 'signedOut' && (
          <div className="space-y-2">
            <p className="text-muted-foreground">
              {signingIn
                ? '请在浏览器中完成登录，完成后会自动检测。'
                : '点击下方按钮运行本机 codex login，登录结果由 Codex CLI 保存。'}
              若浏览器没有打开，可在终端运行 <code className="select-text">codex login</code> 后重新检测。
            </p>
            <Button size="sm" disabled={!!pending} onClick={() => void checkCodex(true)}>
              {signingIn ? '等待登录…' : '使用 ChatGPT 登录 Codex'}
            </Button>
          </div>
        )}
        {status && !ready && status.state !== 'signedOut' && (
          <div className="space-y-2">
            <p className="text-muted-foreground">
              请按照官方指南安装或更新 Codex CLI，确认能在终端运行 <code className="select-text">codex --version</code>
              ，再点击「重新检测」。如果刚修改过 PATH，请退出并重新打开播放器。
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void openUrl(installGuide).catch(() => toast.error('无法打开安装指南', { description: installGuide }))
              }
            >
              <ExternalLink />
              官方安装指南
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      <ModelPicker models={status?.models ?? []} ready={ready && !pending} />
    </section>
  )
}

function ModelPicker({ models, ready }: { models: string[]; ready: boolean }) {
  const model = useAnnotationSettings(state => state.model)
  const [custom, setCustom] = useState<string>()
  function choose(value: string | null) {
    useAnnotationSettings.setState({ model: value })
    setCustom(undefined)
  }

  return (
    <div className="space-y-2">
      <label htmlFor="codex-model" className="font-medium">
        标注模型
      </label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id="codex-model" variant="outline" className="w-full justify-between font-normal" disabled={!ready}>
            <span className="truncate">{model ?? 'Codex 默认模型'}</span>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-64">
          {[null, ...models].map(id => (
            <DropdownMenuItem key={id ?? 'default'} onSelect={() => choose(id)}>
              {id ?? 'Codex 默认模型'}
              {id === model && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => setCustom(model ?? '')}>自定义模型 ID…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {ready && custom !== undefined && (
        <form
          className="flex gap-2"
          onSubmit={event => {
            event.preventDefault()
            choose(custom.trim())
          }}
        >
          <Input
            required
            aria-label="自定义模型 ID"
            placeholder="输入 Codex 支持的模型 ID"
            value={custom}
            maxLength={128}
            pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*"
            onChange={event => setCustom(event.target.value)}
          />
          <Button type="submit">保存</Button>
          <Button type="button" variant="ghost" onClick={() => setCustom(undefined)}>
            取消
          </Button>
        </form>
      )}
      {ready && (
        <p className="text-muted-foreground">
          {models.length === 0
            ? '未读取到本机模型列表，可使用默认模型或输入模型 ID。'
            : model && !models.includes(model)
              ? '当前模型不在本机列表中，请确认账号支持该模型。'
              : '列表来自本机 Codex，实际可用模型取决于账号。'}
          选择后自动保存在本机，下次标注生效。
        </p>
      )}
    </div>
  )
}
