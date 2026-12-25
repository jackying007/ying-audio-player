// Match only inserted annotations. Literal brackets and parentheses belong to the source.
const han = /[\p{Script=Han}々]/u
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u
const smallKana = /[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]/u
const reading = /\((?:[ぁ-ゖー][ぁぃぅぇぉゃゅょゎ]?\((?:[a-z]+|-)\))+\)/uy
const romaji = /\((?:[a-z]+|-)\)/y
const tag = /\[[^\]]*]|<\d+:\d+(?:[.:]\d+)?>/y

function lines(text: string) {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n$/, '')
    .split('\n')
}

export function validateAnnotation(source: string, content: string) {
  const original = lines(source)
  const output = lines(content)
  if (original.length !== output.length) throw new Error('标注行数不一致，可能已截断')
  let added = false
  original.forEach((line, index) => {
    const result = output[index]
    const invalid = () => new Error('标注第 ' + (index + 1) + ' 行与原文不符或标注不完整')
    let cursor = 0
    for (let pos = 0; pos < line.length;) {
      tag.lastIndex = pos
      const token = tag.exec(line)?.[0] ?? String.fromCodePoint(line.codePointAt(pos)!)
      if (!result.startsWith(token, cursor)) throw invalid()
      pos += token.length
      cursor += token.length
      if (token.startsWith('[') || token.startsWith('<')) continue
      const isKana = kana.test(token)
      if (!isKana && !han.test(token)) continue
      const pattern = isKana ? romaji : reading
      pattern.lastIndex = cursor
      const insertion = pattern.exec(result)?.[0]
      if (insertion && (!line.startsWith(insertion, pos) || result.startsWith(insertion, cursor + insertion.length))) {
        cursor += insertion.length
        added = true
      } else if (isKana && !smallKana.test(line[pos] ?? '')) {
        // Han alone is ambiguous, even next to a translation on the same line.
        // Only kana unambiguously require a reading, possibly on the following small kana.
        throw invalid()
      }
    }
    if (cursor !== result.length) throw invalid()
  })
  if (!added) throw new Error('未检测到新增的日语标注')
}
