import { isIOS } from '@/lib/platform'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/app-store'
import { activeLine, parseLyrics, selectLyrics } from '@/lib/lyrics'
import { cn } from 'cn'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { dayjs } from '@/lib/dayjs'
import { useAudioStore, ShowMode, setCurrentTime } from '@/store/audio-store'
import { LyricText } from './lyric-text'

function useLyricTrack(source: 'currentLrc' | 'currentPsLrc') {
  const content = useAudioStore(state => state[source])
  return { content, lines: parseLyrics(content) }
}

export function Lyric() {
  const showMode = useAudioStore(state => state.showMode)
  const original = useLyricTrack('currentLrc')
  const annotated = useLyricTrack('currentPsLrc')
  const preferPsLyrics = useAppStore(state => state.preferPsLyrics)
  const { lines, showPs } = selectLyrics(original.lines, annotated.lines, preferPsLyrics)
  const content = showPs ? annotated.content : original.content
  const current = useAudioStore(state => activeLine(lines, state.currentTime))
  const lrcDivMapRef = useRef(new Map<number, HTMLDivElement>())
  const scrollWrapRef = useRef<HTMLDivElement>(null)

  const userScrollFlag = useRef(false)
  const userScrollFlagClearTimer = useRef<number>(undefined)
  const apiScrollFlag = useRef(false)
  const apiScrollFlagClearTimer = useRef<number>(undefined)
  const onLrcScroll: React.UIEventHandler<HTMLDivElement> = () => {
    if (apiScrollFlag.current) {
      clearTimeout(apiScrollFlagClearTimer.current)
      apiScrollFlagClearTimer.current = setTimeout(() => (apiScrollFlag.current = false), 80)
    } else {
      userScrollFlag.current = true
      clearTimeout(userScrollFlagClearTimer.current)
      userScrollFlagClearTimer.current = setTimeout(() => (userScrollFlag.current = false), 2000)
    }
  }

  function scrollToLine(index: number, behavior: ScrollBehavior) {
    const wrap = scrollWrapRef.current
    if (!wrap) return
    const row = lrcDivMapRef.current.get(index)
    const top = row ? row.offsetTop - (wrap.clientHeight - row.offsetHeight) / 2 : 0
    apiScrollFlag.current = true
    wrap.scrollTo({ top, behavior })
    clearTimeout(apiScrollFlagClearTimer.current)
    apiScrollFlagClearTimer.current = setTimeout(() => (apiScrollFlag.current = false), 50)
  }

  const previousLyrics = useRef<{ content?: string; showPs: boolean }>(null)
  useLayoutEffect(() => {
    const previous = previousLyrics.current
    const changed = !previous || previous.content !== content || previous.showPs !== showPs
    if (changed) {
      previousLyrics.current = { content, showPs }
      clearTimeout(userScrollFlagClearTimer.current)
      userScrollFlag.current = false
    }
    if (!userScrollFlag.current) scrollToLine(current, changed ? 'instant' : 'smooth')
  }, [content, showPs, current])

  useEffect(
    () => () => {
      clearTimeout(userScrollFlagClearTimer.current)
      clearTimeout(apiScrollFlagClearTimer.current)
    },
    []
  )

  return (
    <div
      style={{ paddingTop: 'var(--android-top-inset, env(safe-area-inset-top, 0px))' }}
      className={cn(
        'fixed -bottom-full left-0 w-full h-full z-10 bg-accent transition-all duration-200 flex flex-col',
        showMode === ShowMode.Fullscreen && 'bottom-0',
        isIOS && 'pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]'
      )}
    >
      <div
        className="relative flex-1 h-0 w-full overflow-y-auto overflow-x-hidden"
        ref={scrollWrapRef}
        onScroll={onLrcScroll}
      >
        <div className="h-[50svh]" />
        {!lines.length && <div className="flex flex-col items-center">暂无歌词</div>}
        {lines.map(({ time, text }, i) => (
          <div
            key={time}
            className="flex flex-col items-center my-4 relative p-3"
            ref={dom => {
              if (dom) lrcDivMapRef.current.set(i, dom)
              else lrcDivMapRef.current.delete(i)
            }}
          >
            <div
              className={cn(
                'max-w-full wrap-anywhere text-center cursor-pointer transition-opacity duration-300 opacity-50 hover:opacity-100 peer',
                current === i && 'opacity-100'
              )}
              onClick={() => {
                setCurrentTime(time)
                scrollToLine(i, 'smooth')
              }}
            >
              {text.map((str, j) => (
                <LyricText key={j} text={str} showPs={showPs} />
              ))}
            </div>
            <Separator
              className={cn(
                'transition-all duration-300 opacity-0 peer-hover:opacity-100 absolute top-0',
                current === i && 'opacity-100'
              )}
            />
            <Separator
              className={cn(
                'transition-all duration-300 opacity-0 peer-hover:opacity-100 absolute bottom-0',
                current === i && 'opacity-100'
              )}
            />
            <Badge className="absolute top-[50%] translate-y-[-50%] right-10 select-none transition-all duration-300 opacity-0 peer-hover:opacity-100">
              {dayjs.duration(time, 'seconds').format('mm:ss')}
            </Badge>
          </div>
        ))}
        <div className="h-[50svh]" />
      </div>
      {original.lines.length > 0 && annotated.lines.length > 0 && (
        <div
          role="group"
          aria-label="歌词显示"
          className="absolute top-3 right-3 flex rounded-md border bg-background p-0.75"
        >
          {(['原文', '音标'] as const).map((label, index) => {
            const annotatedMode = index === 1
            const selected = showPs === annotatedMode
            return (
              <Button
                key={label}
                size="xs"
                variant="ghost"
                className="aria-pressed:bg-muted dark:aria-pressed:bg-muted/50"
                aria-pressed={selected}
                tabIndex={showMode === ShowMode.Fullscreen ? 0 : -1}
                onClick={() => useAppStore.setState({ preferPsLyrics: annotatedMode })}
              >
                {label}
              </Button>
            )
          })}
        </div>
      )}
      <div className={cn('h-20 shrink-0 w-full', isIOS && 'h-[calc(5rem+env(safe-area-inset-bottom))]')} />
    </div>
  )
}
