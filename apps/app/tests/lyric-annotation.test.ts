import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseLyricAnnotation } from '../src/lib/lyric-annotation'
import { parseLyrics, selectLyrics } from '../src/lib/lyrics'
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
  const render = (showPs: boolean) => renderToStaticMarkup(createElement(LyricText, { text, showPs }))
  expect(render(selectLyrics(lines, lines, false).showPs)).toBe('<div>私(わ(wa))</div>')
  const annotated = render(selectLyrics([], lines, false).showPs)
  expect(annotated).toBe(render(selectLyrics(lines, lines, true).showPs))
  expect(annotated).toContain('>wa</span>わ</span></span>私</span>')
  expect(renderToStaticMarkup(createElement(LyricText, { text: '歌(<b>合唱</b>)', showPs: true }))).toContain(
    '&lt;b&gt;合唱&lt;/b&gt;'
  )
})
