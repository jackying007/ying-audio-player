export type LyricPart = string | { base: string; reading: LyricPart[] }

// A run ends at punctuation or a change of script. Keep combining marks with their base.
function trailingWord(text: string) {
  let start = 0
  let offset = 0
  let previous = ''
  for (const char of text) {
    let kind = ''
    if (/[\p{Script=Han}々]/u.test(char)) kind = 'han'
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(char)) kind = 'kana'
    else if (/\p{Script=Hangul}/u.test(char)) kind = 'hangul'
    else if (/[\p{L}\p{N}]/u.test(char)) kind = 'word'
    else if (/\p{M}/u.test(char)) kind = previous
    if (kind !== previous) start = offset
    previous = kind
    offset += char.length
  }
  return previous ? text.slice(start) : ''
}

type Level = { parts: LyricPart[]; plainStart: number; open: number; base: string }

export function parseLyricAnnotation(text: string): LyricPart[] {
  if (!text.includes('(')) return [text]
  const root: Level = { parts: [], plainStart: 0, open: -1, base: '' }
  const stack = [root]
  let segmentStart = 0
  for (const match of text.matchAll(/[()]/g)) {
    const index = match.index
    if (match[0] === '(') {
      // Bound the depth of the tree passed to the recursive renderer.
      if (stack.length > 32) return [text]
      const base = trailingWord(text.slice(segmentStart, index))
      stack.push({ parts: [], plainStart: index + 1, open: index, base })
    } else if (stack.length > 1) {
      const level = stack.pop()!
      // Only consume source text once the entire group is valid and closed.
      if (level.base && text.slice(level.open + 1, index).trim()) {
        const parent = stack[stack.length - 1]
        const baseStart = level.open - level.base.length
        if (baseStart > parent.plainStart) parent.parts.push(text.slice(parent.plainStart, baseStart))
        if (index > level.plainStart) level.parts.push(text.slice(level.plainStart, index))
        parent.parts.push({ base: level.base, reading: level.parts })
        parent.plainStart = index + 1
      }
    }
    segmentStart = index + 1
  }
  if (root.plainStart < text.length) root.parts.push(text.slice(root.plainStart))
  return root.parts
}
