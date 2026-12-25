import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { localAudio } from '../src/lib/local-audio'
import { validateAnnotation } from '../src/lib/annotation'
import {
  annotateSong,
  checkCodex,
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
  const first = annotateSong(42, confirm)
  expect(useAnnotationJobs.getState().has(42)).toBe(true)
  expect(await annotateSong(42, confirm)).toBeUndefined()
  expect(await first).toBe('歌.ps.lrc')
  expect(useAnnotationJobs.getState().size).toBe(0)
  expect(target).toHaveBeenCalledWith(42)
  expect(confirm).not.toHaveBeenCalled()
  expect(generate.mock.calls).toEqual([[42, null, null]])
  expect(save).toHaveBeenCalledWith(42, original, annotated, null)
})

test('cancel before running Codex and pass the confirmed version on retry', async () => {
  const { generate, confirm, save } = setup('v1')
  confirm.mockResolvedValueOnce(false)
  expect(await annotateSong(1, confirm)).toBeUndefined()
  expect(confirm).toHaveBeenCalledWith('歌.ps.lrc')
  expect(generate).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  await annotateSong(1, confirm)
  expect(generate).toHaveBeenCalledWith(1, 'v1', null)
  expect(save).toHaveBeenCalledWith(1, original, annotated, 'v1')
})

test('apply a selected Codex model on the next run and allow resetting to the CLI default', async () => {
  const { generate, confirm } = setup()
  useAnnotationSettings.setState({ model: 'gpt-example' })
  try {
    await annotateSong(1, confirm)
  } finally {
    useAnnotationSettings.setState({ model: null })
  }
  await annotateSong(2, confirm)
  expect(generate.mock.calls).toEqual([
    [1, null, 'gpt-example'],
    [2, null, null]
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
  await expect(annotateSong(3, confirm)).rejects.toThrow('没有歌词')
  expect(generate).not.toHaveBeenCalled()
  generate.mockRejectedValueOnce(new Error('请使用 ChatGPT 登录 Codex'))
  await expect(annotateSong(3, confirm)).rejects.toThrow('ChatGPT')
  for (const content of ['', output, annotated.replace('我是', '你是')]) {
    generate.mockResolvedValueOnce({ source: original, content })
    await expect(annotateSong(3, confirm)).rejects.toThrow()
  }
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('写入失败'))
  await expect(annotateSong(3, confirm)).rejects.toThrow('写入失败')
  expect(useAnnotationJobs.getState().size).toBe(0)
  expect(await annotateSong(3, confirm)).toBe('歌.ps.lrc')
})

test('validation allows repeated tags, original parentheses, word readings, contracted sounds and gemination', () => {
  const source = '[00:01.1][00:02]大人 (Live) きゃきっと'
  const result = '[00:01.1][00:02]大人(お(o)と(to)な(na)) (Live) きゃ(kya)き(ki)っ(t)と(to)'
  validateAnnotation(source + '\r\n' + source, result + '\n' + result)
  validateAnnotation('は(ha)', 'は(ha)(ha)')
  validateAnnotation('音楽\n音乐', '音(お(o)ん(n))楽(が(ga)く(ku))\n音乐')
  validateAnnotation('私は（我是）', '私(わ(wa)た(ta)し(si))は(ha)（我是）')
  expect(() => validateAnnotation('音乐', '音乐')).toThrow('未检测到')
  for (const invalid of [
    result.replace('00:01.1', '00:01.10'),
    result.replace('(Live)', ''),
    result.replace('(kya)', ''),
    result.replace('な(na))', 'な(na)'),
    result + ' done',
    '~~~\n' + result + '\n~~~',
    source
  ]) {
    expect(() => validateAnnotation(source, invalid)).toThrow()
  }
  expect(() => validateAnnotation(original, annotated.replace('[ti:音楽]', '[ti:音楽(がく)]'))).toThrow()
})
