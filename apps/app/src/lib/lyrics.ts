export type LyricLine = { time: number; text: string[] }
const lyricModes = ['original', 'annotated', 'reading'] as const
export type LyricMode = (typeof lyricModes)[number]

export function isLyricMode(value: unknown): value is LyricMode {
  return lyricModes.some(mode => mode === value)
}

export function parseLyrics(content?: string): LyricLine[] {
  if (!content) return []
  const groups = new Map<number, string[]>()
  for (const line of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const tags = line.match(/^(?:\[\d+:\d{2}(?:\.\d+)?\])+/)?.[0]
    if (!tags) continue
    const text = line.slice(tags.length)
    for (const [, minutes, seconds] of tags.matchAll(/\[(\d+):(\d{2}(?:\.\d+)?)\]/g)) {
      const time = Number(minutes) * 60 + Number(seconds)
      const group = groups.get(time)
      if (group) group.push(text)
      else groups.set(time, [text])
    }
  }
  return Array.from(groups, ([time, text]) => ({ time, text })).sort((a, b) => a.time - b.time)
}

export function selectLyrics(original: LyricLine[], annotated: LyricLine[], preferred: LyricMode) {
  const modes = lyricModes.filter(mode => (mode === 'original' ? original : annotated).length > 0)
  const mode = modes.includes(preferred) ? preferred : (modes[0] ?? 'original')
  return { modes, mode, lines: mode === 'original' ? original : annotated }
}

export function activeLine(lines: LyricLine[], currentTime?: number) {
  if (currentTime === undefined || Number.isNaN(currentTime)) return -1
  // parseLyrics sorts timestamps. Find the first line after the playhead.
  let low = 0
  let high = lines.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (lines[mid].time <= currentTime) low = mid + 1
    else high = mid
  }
  return low - 1
}
