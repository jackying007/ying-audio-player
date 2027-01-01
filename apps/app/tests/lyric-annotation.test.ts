import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseLyricAnnotation } from '../src/lib/lyric-annotation'
import { parseLyrics, selectLyrics, type LyricMode } from '../src/lib/lyrics'
import { LyricText } from '../src/layout/audio-player/lyric-text'

test('groups unannotated words and keeps each nested reading with its own kana', () => {
  expect(parseLyricAnnotation('私(わ(wa)た(ta)し(si))は(ha)大人(お(o)と(to)な(na))')).toEqual([
    {
      base: '私',
      reading: [
        { base: 'わ', reading: ['wa'] },
        { base: 'た', reading: ['ta'] },
        { base: 'し', reading: ['si'] }
      ]
    },
    { base: 'は', reading: ['ha'] },
    {
      base: '大人',
      reading: [
        { base: 'お', reading: ['o'] },
        { base: 'と', reading: ['to'] },
        { base: 'な', reading: ['na'] }
      ]
    }
  ])
})

test('respects spaces, punctuation, previous readings and script changes at each level', () => {
  expect(parseLyricAnnotation('前 今日は(ha)、音(おん)楽(がく) きゃ(kya)！')).toEqual([
    '前 今日',
    { base: 'は', reading: ['ha'] },
    '、',
    { base: '音', reading: ['おん'] },
    { base: '楽', reading: ['がく'] },
    ' ',
    { base: 'きゃ', reading: ['kya'] },
    '！'
  ])
  expect(parseLyricAnnotation('歌声(合唱 / きゃ(kya)！)（译文）')).toEqual([
    { base: '歌声', reading: ['合唱 / ', { base: 'きゃ', reading: ['kya'] }, '！'] },
    '（译文）'
  ])
  expect(parseLyricAnnotation('𠮷野(よしの)か\u3099(ga)')).toEqual([
    { base: '𠮷野', reading: ['よしの'] },
    { base: 'か\u3099', reading: ['ga'] }
  ])
})

test('both lyric modes align each Korean syllable separately from adjacent numbers and other scripts', () => {
  const text = 'K사(sa)랑(rang)2해(hae)あ'
  expect(parseLyricAnnotation(text)).toEqual([
    'K',
    { base: '사', reading: ['sa'] },
    { base: '랑', reading: ['rang'] },
    '2',
    { base: '해', reading: ['hae'] },
    'あ'
  ])
  for (const mode of ['annotated', 'reading'] as const) {
    const html = renderToStaticMarkup(createElement(LyricText, { text, mode }))
    expect(html).toContain('>sa</span>사</span>')
    expect(html).toContain('>rang</span>랑</span>2')
    expect(html).toContain('>hae</span>해</span>あ')
  }
})

test('keeps malformed and unattached groups verbatim without consuming adjacent annotations', () => {
  for (const text of ['(Live)', '歌 (Live)', '歌()', '歌(  )', '歌(う( u )た', '歌)', '歌（うた）', '(歌(うた))']) {
    expect(parseLyricAnnotation(text)).toEqual([text])
  }
  expect(parseLyricAnnotation('前)は(ha)(ha)歌()次(つぎ)後(あと')).toEqual([
    '前)',
    { base: 'は', reading: ['ha'] },
    '(ha)歌()',
    { base: '次', reading: ['つぎ'] },
    '後(あと'
  ])
})

test('nested readings are depth limited for untrusted lyrics', () => {
  const nested = (depth: number) => '字('.repeat(depth) + 'じ' + ')'.repeat(depth)
  let parts = parseLyricAnnotation(nested(32))
  for (let i = 0; i < 32; i++) {
    const part = parts[0]
    if (typeof part === 'string') throw new Error('Expected nested reading')
    expect(part.base).toBe('字')
    parts = part.reading
  }
  expect(parts).toEqual(['じ'])
  for (const depth of [33, 10000]) {
    const text = '前(まえ)' + nested(depth)
    expect(parseLyricAnnotation(text)).toEqual([text])
  }
})

test('only the displayed annotation track renders stacked readings, including automatic fallback', () => {
  const text = '私(わ(wa))'
  const lines = parseLyrics('[00:01]' + text)
  const render = (mode: LyricMode) => renderToStaticMarkup(createElement(LyricText, { text, mode }))
  expect(render(selectLyrics(lines, lines, 'original').mode)).toBe('<div>私(わ(wa))</div>')
  const annotated = render(selectLyrics([], lines, 'original').mode)
  expect(annotated).toBe(render(selectLyrics(lines, lines, 'annotated').mode))
  expect(annotated).toContain('>wa</span>わ</span></span>私</span>')
  expect(renderToStaticMarkup(createElement(LyricText, { text: '歌(<b>合唱</b>)', mode: 'annotated' }))).toContain(
    '&lt;b&gt;合唱&lt;/b&gt;'
  )
})

test('reading mode keeps the Japanese base under spaced final readings and preserves translations', () => {
  const ps = parseLyrics('[00:01]大人(お(o)と(to)な(na))は(ha)  音(おん)、レ(re)ー(-)！ Hello 2026\n[00:01]中文翻译')
  const { mode, lines } = selectLyrics([], ps, 'reading')
  const [lyrics, translation] = lines[0].text.map(text =>
    renderToStaticMarkup(createElement(LyricText, { text, mode }))
  )
  expect(lyrics).toContain('>o to na</span>大人</span>')
  expect(lyrics).not.toMatch(/[とな]/)
  expect(lyrics).toContain('>ha</span>は</span>  ')
  expect(lyrics).toContain('>おん</span>音</span>、')
  expect(lyrics).toContain('>re</span>レ</span>')
  expect(lyrics).toContain('>-</span>ー</span>！ Hello 2026</div>')
  expect(translation).toContain('>中文翻译</div>')
})

test('reading mode skips all intermediate layers without adding spaces around punctuation', () => {
  const text = '字(甲(あ(a)い(i))乙(う(u))、え(e)  お(o))'
  const html = renderToStaticMarkup(createElement(LyricText, { text, mode: 'reading' }))
  expect(html).toContain('>a i u、e  o</span>字</span>')
  expect(html).not.toMatch(/[甲乙あいうえお]/)
})

test('reading mode preserves malformed groups and escapes the innermost text', () => {
  const text = '歌() 字(じ(<i>ji</i>)) 音(おん'
  const html = renderToStaticMarkup(createElement(LyricText, { text, mode: 'reading' }))
  expect(html).toContain('>歌() <span')
  expect(html).toContain('>&lt;i&gt;ji&lt;/i&gt;</span>字</span> 音(おん</div>')
})
