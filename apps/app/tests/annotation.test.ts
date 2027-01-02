import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { localAudio } from '../src/lib/local-audio'
import { validateAnnotation } from '../src/lib/annotation'
import {
  annotateSong,
  checkCodex,
  checkHarness,
  useHarnessStatus,
  useAnnotationJobs,
  useAnnotationSettings,
  useCodexStatus
} from '../src/store/annotation-store'

const input = '[00:37.270]私は音楽プレーヤーです'
const output =
  '[00:37.270]私(わ(wa)た(ta)し(si))は(ha)音(お(o)ん(n))楽(が(ga)く(ku))プ(pu)レ(re)ー(-)ヤ(ya)ー(-)で(de)す(su)'
const original = '\uFEFF[ti:音楽]\r\n\r\n' + input + '\r\n[00:37.270]我是音乐播放器\r\n'
const annotated = original.replace(input, output)

afterEach(() => {
  mock.restore()
  useAnnotationSettings.setState(useAnnotationSettings.getInitialState(), true)
  useHarnessStatus.setState({}, true)
  useCodexStatus.setState({}, true)
})

function setup(version: string | null = null) {
  const target = spyOn(localAudio, 'annotationTarget').mockResolvedValue({ filename: '歌.ps.lrc', version })
  const generate = spyOn(localAudio, 'generateAnnotation').mockResolvedValue({ source: original, content: annotated })
  const save = spyOn(localAudio, 'saveAnnotation').mockResolvedValue(undefined)
  const confirm = mock(async (_filename: string) => true)
  return { target, generate, save, confirm }
}

test('run Codex once for the selected song and save its entire output unchanged', async () => {
  const { target, generate, save, confirm } = setup()
  const first = annotateSong(42, 'ja', confirm)
  expect(useAnnotationJobs.getState().get(42)).toBe('ja')
  expect(await annotateSong(42, 'ja', confirm)).toBeUndefined()
  expect(await annotateSong(42, 'ko', confirm)).toBeUndefined()
  expect(await first).toBe('歌.ps.lrc')
  expect(useAnnotationJobs.getState().size).toBe(0)
  expect(target).toHaveBeenCalledWith(42)
  expect(confirm).not.toHaveBeenCalled()
  expect(generate.mock.calls).toEqual([[42, null, null, 'ja', 'codex']])
  expect(save).toHaveBeenCalledWith(42, original, annotated, null)
})

test('cancel before running Codex and pass the confirmed version on retry', async () => {
  const { generate, confirm, save } = setup('v1')
  confirm.mockResolvedValueOnce(false)
  expect(await annotateSong(1, 'ja', confirm)).toBeUndefined()
  expect(confirm).toHaveBeenCalledWith('歌.ps.lrc')
  expect(generate).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  await annotateSong(1, 'ja', confirm)
  expect(generate).toHaveBeenCalledWith(1, 'v1', null, 'ja', 'codex')
  expect(save).toHaveBeenCalledWith(1, original, annotated, 'v1')
})

test('apply a selected Codex model on the next run and allow resetting to the CLI default', async () => {
  const { generate, confirm } = setup()
  useAnnotationSettings.setState({ model: 'gpt-example' })
  try {
    await annotateSong(1, 'ja', confirm)
  } finally {
    useAnnotationSettings.setState({ model: null })
  }
  await annotateSong(2, 'ja', confirm)
  expect(generate.mock.calls).toEqual([
    [1, null, 'gpt-example', 'ja', 'codex'],
    [2, null, null, 'ja', 'codex']
  ])
})

test('checking local Codex never logs in automatically and login refreshes the catalog', async () => {
  const ready = { state: 'ready' as const, version: '1.2.3', models: ['model-a'] }
  const status = spyOn(localAudio, 'codexStatus')
    .mockResolvedValueOnce({ state: 'missing', version: null, models: [] })
    .mockResolvedValueOnce({ state: 'signedOut', version: ready.version, models: [] })
    .mockResolvedValue(ready)
  const login = spyOn(localAudio, 'codexLogin').mockResolvedValue(undefined)
  await checkCodex()
  expect(useCodexStatus.getState().status?.state).toBe('missing')
  await checkCodex()
  expect(useCodexStatus.getState().status?.state).toBe('signedOut')
  expect(login).not.toHaveBeenCalled()
  await Promise.all([checkCodex(true), checkCodex(true)])
  expect(login).toHaveBeenCalledTimes(1)
  expect(status).toHaveBeenCalledTimes(3)
  expect(useCodexStatus.getState().status).toEqual(ready)
  status.mockRejectedValueOnce(new Error('IPC failed'))
  await checkCodex()
  expect(useCodexStatus.getState().status).toBeUndefined()
  expect(useCodexStatus.getState().error).toContain('重新检测')
})

test('return to the login prompt after Codex login is interrupted', async () => {
  spyOn(localAudio, 'codexLogin').mockRejectedValue('登录超时')
  spyOn(localAudio, 'codexStatus').mockResolvedValue({ state: 'signedOut', version: '1', models: [] })
  await checkCodex(true)
  expect(useCodexStatus.getState().error).toBe('登录超时')
  expect(useCodexStatus.getState().pending).toBeUndefined()
})

test('missing lyrics, Codex failure, incomplete output and changes to translations preserve old files', async () => {
  const { target, generate, save, confirm } = setup('old')
  target.mockRejectedValueOnce(new Error('歌曲没有歌词'))
  await expect(annotateSong(3, 'ja', confirm)).rejects.toThrow('没有歌词')
  expect(generate).not.toHaveBeenCalled()
  generate.mockRejectedValueOnce(new Error('请使用 ChatGPT 登录 Codex'))
  await expect(annotateSong(3, 'ja', confirm)).rejects.toThrow('ChatGPT')
  for (const content of ['', output, annotated.replace('我是', '你是')]) {
    generate.mockResolvedValueOnce({ source: original, content })
    await expect(annotateSong(3, 'ja', confirm)).rejects.toThrow()
  }
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('写入失败'))
  await expect(annotateSong(3, 'ja', confirm)).rejects.toThrow('写入失败')
  expect(useAnnotationJobs.getState().size).toBe(0)
  expect(await annotateSong(3, 'ja', confirm)).toBe('歌.ps.lrc')
})

test('validation allows repeated tags, original parentheses, word readings, contracted sounds and gemination', () => {
  const validateJapanese = (source: string, result: string) => validateAnnotation(source, result, 'ja')
  const source = '[00:01.1][00:02]大人 (Live) きゃきっと'
  const result = '[00:01.1][00:02]大人(お(o)と(to)な(na)) (Live) きゃ(kya)き(ki)っ(t)と(to)'
  validateJapanese(source + '\r\n' + source, result + '\n' + result)
  validateJapanese('は(ha)', 'は(ha)(ha)')
  validateJapanese('音楽\n音乐', '音(お(o)ん(n))楽(が(ga)く(ku))\n音乐')
  validateJapanese('私は（我是）', '私(わ(wa)た(ta)し(si))は(ha)（我是）')
  expect(() => validateJapanese('音乐', '音乐')).toThrow('未检测到')
  for (const invalid of [
    result.replace('00:01.1', '00:01.10'),
    result.replace('(Live)', ''),
    result.replace('(kya)', ''),
    result.replace('な(na))', 'な(na)'),
    result + ' done',
    '~~~\n' + result + '\n~~~',
    source
  ]) {
    expect(() => validateJapanese(source, invalid)).toThrow()
  }
  expect(() => validateJapanese(original, annotated.replace('[ti:音楽]', '[ti:音楽(がく)]'))).toThrow()
})

test('Korean annotation replaces a confirmed sidecar only after validation and shares the selected model', async () => {
  const { generate, confirm, save } = setup('old')
  const source = '[00:01]한국어 こんにちは'
  const content = '[00:01]한(han)국(gu)어(geo) こんにちは'
  confirm.mockResolvedValueOnce(false)
  expect(await annotateSong(4, 'ko', confirm)).toBeUndefined()
  expect(generate).not.toHaveBeenCalled()
  await expect(annotateSong(4, 'ko', confirm)).rejects.toThrow()
  generate.mockResolvedValueOnce({ source, content: content.replace('(gu)', '') })
  await expect(annotateSong(4, 'ko', confirm)).rejects.toThrow('不完整')
  expect(save).not.toHaveBeenCalled()
  generate.mockResolvedValueOnce({ source, content })
  useAnnotationSettings.setState({ model: 'shared' })
  try {
    expect(await annotateSong(4, 'ko', confirm)).toBe('歌.ps.lrc')
  } finally {
    useAnnotationSettings.setState({ model: null })
  }
  expect(generate).toHaveBeenLastCalledWith(4, 'old', 'shared', 'ko', 'codex')
  expect(save.mock.calls).toEqual([[4, source, content, 'old']])
  expect(useAnnotationJobs.getState().size).toBe(0)
})

test('the Japanese prompt preserves okurigana outside kanji readings', async () => {
  const prompt = await Bun.file(
    new URL('../src-tauri/src/local_audio/annotation/japanese-prompt.txt', import.meta.url)
  ).text()
  const [, source, content] = prompt.split(/示例(?:输入|输出)\r?\n/)
  expect(content).toContain('激(は(ha)げ(ge))し(si)く(ku)')
  validateAnnotation(source, content, 'ja')
  const missingKana = content.replace('激(は(ha)げ(ge))し(si)', '激(は(ha)げ(ge)し(si))')
  expect(() => validateAnnotation(source, missingKana, 'ja')).toThrow('与原文不符')
})

test('the Korean Codex prompt demonstrates a complete, valid annotation', async () => {
  const prompt = await Bun.file(
    new URL('../src-tauri/src/local_audio/annotation/korean-prompt.txt', import.meta.url)
  ).text()
  const [, source, content] = prompt.split(/示例(?:输入|输出)\r?\n/)
  expect(content).toContain('한(han)국(gu)어(geo)')
  validateAnnotation(source, content, 'ko')
})

test('Korean readings cover each syllable without rewriting tags, translations or literal parentheses', () => {
  const source = '[ti:학교]\n[00:01][00:02]K학교 (Live) <00:03.00>국물 123 あ\n[00:01]学校'
  const result = source.replace('K학교', 'K학(hak)교(kkyo)').replace('국물', '국(gung)물(mul)')
  validateAnnotation(source, result, 'ko')
  validateAnnotation('가(ga) ㅋㅋ', '가(ga)(ga) ㅋㅋ', 'ko')
  validateAnnotation('한국어'.normalize('NFD'), '한(han)국(gu)어(geo)'.normalize('NFD'), 'ko')
  validateAnnotation('한국어 は', '한국어 は(ha)', 'ja')
  expect(() => validateAnnotation('[ti:학교]あ', '[ti:학교]あ', 'ko')).toThrow('未检测到新增的韩语标注')
  expect(() => validateAnnotation('가(ga)나', '가(ga)나(na)', 'ko')).toThrow()
  for (const invalid of [
    result.replace('학(hak)교(kkyo)', '학교(hakkkyo)'),
    result.replace('(hak)', '(Hak)'),
    result.replace('(hak)', '(-)'),
    result.replace('(hak)', '(하(ha))'),
    result.replace('국(gung)', '궁(gung)'),
    result.replace('[ti:학교]', '[ti:학(hak)교(kkyo)]'),
    result.replace('<00:03.00>', '<00:05.00>'),
    result.replace('(Live)', ''),
    result.replace('あ', 'あ(a)'),
    result.replace('学校', '学(xue)校'),
    result.split('\n').slice(0, 2).join('\n')
  ]) {
    expect(() => validateAnnotation(source, invalid, 'ko')).toThrow()
  }
})

test('Harness detection only checks installation, without generating lyrics or starting login', async () => {
  const status = spyOn(localAudio, 'harnessStatus').mockResolvedValue({ state: 'installed', version: '0.4.0-rc.2' })
  const login = spyOn(localAudio, 'codexLogin')
  const { generate } = setup()
  await Promise.all([checkHarness(), checkHarness()])
  expect(status).toHaveBeenCalledTimes(1)
  expect(useHarnessStatus.getState().status?.state).toBe('installed')
  expect(login).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
  status.mockRejectedValueOnce(new Error('unavailable'))
  await checkHarness()
  expect(useHarnessStatus.getState().error).toContain('重新检测')
  expect(useHarnessStatus.getState().status).toBeUndefined()
})

test('preserve the legacy Codex model and snapshot Harness settings before overwrite confirmation', async () => {
  const { generate, confirm, save } = setup('old')
  useAnnotationSettings.setState({ model: 'old-codex' })
  expect(useAnnotationSettings.getState().provider).toBe('codex')
  useAnnotationSettings.setState({ provider: 'deepseek', harnessModel: 'deepseek-v4-pro' })
  const job = annotateSong(1, 'ja', confirm)
  useAnnotationSettings.setState({ provider: 'codex' })
  expect(await annotateSong(1, 'ko', confirm)).toBeUndefined()
  await job
  expect(generate).toHaveBeenCalledWith(1, 'old', 'deepseek-v4-pro', 'ja', 'deepseek')
  expect(save).toHaveBeenCalledWith(1, original, annotated, 'old')
  await annotateSong(2, 'ja', confirm)
  expect(generate).toHaveBeenLastCalledWith(2, 'old', 'old-codex', 'ja', 'codex')
  useAnnotationSettings.setState({ provider: 'deepseek' })
  const source = '[00:01]한국어'
  const content = '[00:01]한(han)국(gu)어(geo)'
  generate.mockResolvedValueOnce({ source, content })
  await annotateSong(2, 'ko', confirm)
  expect(generate).toHaveBeenLastCalledWith(2, 'old', 'deepseek-v4-pro', 'ko', 'deepseek')
  expect(save).toHaveBeenLastCalledWith(2, source, content, 'old')
})

test('failed or incomplete Harness runs never fall back to Codex or replace the sidecar', async () => {
  const { generate, confirm, save } = setup('old')
  useAnnotationSettings.setState({ provider: 'deepseek' })
  generate.mockRejectedValueOnce(new Error('请登录 DeepSeek Harness'))
  await expect(annotateSong(1, 'ja', confirm)).rejects.toThrow('登录')
  generate.mockResolvedValueOnce({ source: original, content: '[00:01]incomplete' })
  await expect(annotateSong(1, 'ja', confirm)).rejects.toThrow()
  expect(generate.mock.calls).toEqual(Array(2).fill([1, 'old', 'deepseek-flash', 'ja', 'deepseek']))
  expect(save).not.toHaveBeenCalled()
  expect(useAnnotationJobs.getState().size).toBe(0)
})

test('an old unlisted Harness model falls back to Flash', async () => {
  const { generate, confirm } = setup()
  useAnnotationSettings.setState({ provider: 'deepseek', harnessModel: 'old-custom' })
  await annotateSong(1, 'ja', confirm)
  expect(generate).toHaveBeenCalledWith(1, null, 'deepseek-flash', 'ja', 'deepseek')
})
