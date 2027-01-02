import { useEffect } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Check, ChevronDown, CircleCheck, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  checkCodex,
  checkHarness,
  harnessModels,
  providerNames,
  useAnnotationSettings,
  useCodexStatus,
  useHarnessStatus
} from '@/store/annotation-store'

const labels = {
  missing: '未安装或未找到',
  broken: '无法运行',
  incompatible: '请更新版本',
  installed: '已安装',
  signedOut: '需要使用 ChatGPT 登录',
  ready: 'ChatGPT 已登录'
}

export function AnnotationSettings() {
  const provider = useAnnotationSettings(state => state.provider)
  const harness = provider === 'deepseek'
  return (
    <section id="codex" className="space-y-4 border-t pt-6 text-sm" aria-labelledby="codex-heading">
      <div className="space-y-1">
        <h2 id="codex-heading" className="text-base font-semibold">
          罗马音标注
        </h2>
        <p className="text-muted-foreground">
          右键本地歌曲，选择日语或韩语罗马音标注。两种语言共用以下设置。
          本机工具会将整份歌词（含译文和元数据）发送给所选模型，使用
          {harness ? '当前 DeepSeek 账号的额度' : '当前 ChatGPT 账号的 Codex 额度'}。
        </p>
      </div>
      <Tabs
        value={provider}
        onValueChange={value => {
          if (value === 'codex' || value === 'deepseek') useAnnotationSettings.setState({ provider: value })
        }}
        className="gap-4"
      >
        <div className="space-y-2">
          <div id="annotation-provider-label" className="font-medium">
            标注工具
          </div>
          <TabsList aria-labelledby="annotation-provider-label" className="*:flex-initial">
            <TabsTrigger value="codex">{providerNames.codex}</TabsTrigger>
            <TabsTrigger value="deepseek">{providerNames.deepseek}</TabsTrigger>
          </TabsList>
        </div>
        {(['codex', 'deepseek'] as const).map(id => (
          <TabsContent key={id} value={id} className="space-y-4">
            <ProviderSettings harness={id === 'deepseek'} />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

function ProviderSettings({ harness }: { harness: boolean }) {
  const codexStatus = useCodexStatus()
  const harnessStatus = useHarnessStatus()
  const { status, pending, error } = harness ? harnessStatus : codexStatus
  const installGuide = harness
    ? 'https://github.com/deepseek-ai/deepseek-harness'
    : 'https://developers.openai.com/codex/cli/'
  useEffect(() => {
    if (harness) void checkHarness()
    else void checkCodex()
  }, [harness])

  const ready = status?.state === 'ready' || status?.state === 'installed'
  const signingIn = pending === 'login'
  return (
    <>
      <div className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{harness ? 'DeepSeek Harness' : 'Codex CLI'}</span>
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
            onClick={() => void (harness ? checkHarness() : checkCodex())}
          >
            <RefreshCw />
            重新检测
          </Button>
        </div>
        {harness && ready && (
          <p className="text-muted-foreground">
            请在 DeepSeek Harness 桌面版中登录 DeepSeek 账号。标注时检查登录状态，不使用 API Key。
          </p>
        )}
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
              {harness
                ? '请安装或更新 DeepSeek Harness 桌面版，再点击「重新检测」。'
                : '请安装或更新 Codex CLI，确认终端能运行 codex --version，再点击「重新检测」。'}
              如果刚修改过 PATH，请退出并重新打开播放器。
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
      <ModelPicker
        harness={harness}
        models={harness ? harnessModels : (codexStatus.status?.models ?? [])}
        ready={ready && !pending}
      />
    </>
  )
}

function ModelPicker({ harness, models, ready }: { harness: boolean; models: string[]; ready: boolean }) {
  const saved = useAnnotationSettings(state => (harness ? state.harnessModel : state.model))
  const model = saved && models.includes(saved) ? saved : harness ? harnessModels[0] : null
  function choose(value: string | null) {
    if (harness) useAnnotationSettings.setState({ harnessModel: value ?? harnessModels[0] })
    else useAnnotationSettings.setState({ model: value })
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
          {(harness ? models : [null, ...models]).map(id => (
            <DropdownMenuItem key={id ?? 'default'} onSelect={() => choose(id)}>
              {id ?? 'Codex 默认模型'}
              {id === model && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {ready && (
        <p className="text-muted-foreground">
          {harness
            ? '列表为内置候选模型，实际可用性取决于 DeepSeek 账号。'
            : models.length === 0
              ? '未读取到本机模型列表，将使用 Codex 默认模型。'
              : '列表来自本机 Codex，实际可用模型取决于账号。'}
          选择后自动保存在本机，下次标注生效。
        </p>
      )}
    </div>
  )
}
