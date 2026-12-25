import { memo } from 'react'
import { parseLyricAnnotation, type LyricPart } from '@/lib/lyric-annotation'

function renderParts(parts: LyricPart[]): React.ReactNode {
  return parts.map((part, index) =>
    typeof part === 'string' ? (
      part
    ) : (
      <span key={index} className="inline-block max-w-full align-baseline px-[0.1em] text-center">
        <span className="block text-[max(0.75em,0.625rem)] leading-tight">{renderParts(part.reading)}</span>
        {part.base}
      </span>
    )
  )
}

export const LyricText = memo(function LyricText({ text, showPs }: { text: string; showPs: boolean }) {
  return showPs ? (
    <div className="wrap-anywhere whitespace-pre-wrap">{renderParts(parseLyricAnnotation(text))}</div>
  ) : (
    <div>{text}</div>
  )
})
