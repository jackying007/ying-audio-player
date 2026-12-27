import { parseLyricAnnotation, type LyricPart } from '@/lib/lyric-annotation'
import type { LyricMode } from '@/lib/lyrics'

function readingText(parts: LyricPart[]): string {
  let text = ''
  for (const [index, part] of parts.entries()) {
    if (typeof part === 'string') {
      text += part
    } else {
      if (index > 0 && typeof parts[index - 1] !== 'string') text += ' '
      text += readingText(part.reading)
    }
  }
  return text
}

function renderParts(parts: LyricPart[], mode: 'annotated' | 'reading'): React.ReactNode {
  return parts.map((part, index) =>
    typeof part === 'string' ? (
      part
    ) : (
      <span
        key={index}
        className={`inline-block max-w-full align-baseline text-center ${mode === 'reading' ? 'px-[0.16em]' : 'px-[0.1em]'}`}
      >
        <span className="block text-[max(0.75em,0.625rem)] leading-tight">
          {mode === 'reading' ? readingText(part.reading) : renderParts(part.reading, mode)}
        </span>
        {part.base}
      </span>
    )
  )
}

export function LyricText({ text, mode }: { text: string; mode: LyricMode }) {
  if (mode === 'original') return <div>{text}</div>
  const parts = parseLyricAnnotation(text)
  return <div className="wrap-anywhere whitespace-pre-wrap">{renderParts(parts, mode)}</div>
}
