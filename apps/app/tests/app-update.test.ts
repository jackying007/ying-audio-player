import { createUpdateStore } from '../src/store/update-store'
import { expect, test } from 'bun:test'
import { resolveRelease } from '../src/lib/app-update'
import type { GithubRelease } from '../src/api/types'

const names = [
  'ying-audio-player_0.2.0_windows-x64-setup.exe',
  'ying-audio-player_0.2.0_macos-aarch64.dmg',
  'ying-audio-player_0.2.0_android-aarch64.apk',
  'ying-audio-player_0.2.0_ios.ipa'
]
const release: GithubRelease = {
  tag_name: 'v0.2.0',
  body: '发布说明',
  draft: false,
  prerelease: false,
  assets: names.map(name => ({ name, size: 1234, digest: 'sha256:' + 'ab'.repeat(32) }))
}
const check = (target: string, changes: Partial<GithubRelease> = {}, version = '0.1.0') =>
  resolveRelease({ ...release, ...changes }, { target, version })

function fixture(target = 'android-aarch64') {
  return {
    info: async () => ({ target, version: '0.1.0' }),
    latest: async () => release,
    download: async () => {},
    cancel: async () => {},
    install: async () => 'ready' as const
  }
}

test('reading version is offline, failed checks can retry, iOS never downloads', async () => {
  let checks = 0
  const store = createUpdateStore({
    ...fixture('ios-aarch64'),
    latest: async () => {
      if (++checks === 1) throw new TypeError('offline')
      return release
    },
    download: async () => {
      throw new Error('unexpected download')
    }
  })
  await store.loadBuild()
  expect(checks).toBe(0)
  await Promise.all([store.check(), store.check()])
  expect(checks).toBe(1)
  expect(store.store.getState().error).toContain('网络')
  await store.check()
  await store.download()
  expect(store.store.getState()).toMatchObject({ step: 'available', error: undefined })
})

test('cancel ignores stale progress, retry and permission changes reuse the verified APK', async () => {
  const reports: ((n: number) => void)[] = []
  let reject!: (error: Error) => void
  let installs = 0
  const updater = createUpdateStore({
    ...fixture(),
    download: async (_id, _version, _asset, report) => {
      reports.push(report)
      report(100)
      if (reports.length === 1)
        await new Promise<void>((_, fail) => {
          reject = fail
        })
    },
    cancel: async () => reject(new Error('cancelled')),
    install: async () => (++installs === 1 ? 'permission' : 'ready')
  })
  await updater.check()
  const first = updater.download()
  await updater.download()
  expect(reports).toHaveLength(1)
  expect(updater.store.getState().received).toBe(100)
  await updater.cancel()
  await first
  expect(updater.store.getState()).toMatchObject({ step: 'available', error: undefined })
  const next = updater.download()
  reports[0](500)
  expect(updater.store.getState().received).toBe(100)
  await next
  expect(updater.store.getState().step).toBe('ready')
  expect(installs).toBe(0)
  await updater.install()
  expect(updater.store.getState().step).toBe('permission')
  await updater.install()
  expect(updater.store.getState().step).toBe('ready')
  // Returning from a cancelled Android installer must not require another download.
  await updater.install()
  expect(installs).toBe(3)
  await updater.cancel()
  expect(updater.store.getState().step).toBe('available')
  expect(reports).toHaveLength(2)
})

test('download or installation errors keep the release available for retry', async () => {
  let downloads = 0
  let installs = 0
  const updater = createUpdateStore({
    ...fixture('windows-x86_64'),
    download: async () => {
      if (++downloads === 1) throw new Error('invalid hash')
    },
    install: async () => {
      installs++
      throw new Error('launch failed')
    }
  })
  await updater.check()
  await updater.download()
  await updater.install()
  expect(installs).toBe(0)
  expect(updater.store.getState().error).toBe('invalid hash')
  await updater.download()
  await updater.install()
  expect(updater.store.getState()).toMatchObject({ step: 'available', error: 'launch failed' })
})

test('v0.2.0 DMG is for manual installation only, iOS only links to the release', () => {
  expect(check('windows-x86_64', { assets: [release.assets[0]] })?.asset).toBeDefined()
  expect(check('android-aarch64', { assets: [release.assets[2]] })?.asset).toBeDefined()
  expect(check('macos-aarch64')?.asset).toBeUndefined()
  expect(check('macos-aarch64')?.warning).toBeTruthy()
  expect(check('ios-aarch64')).toMatchObject({
    url: 'https://github.com/jackying007/ying-audio-player/releases/tag/v0.2.0',
    notes: '发布说明'
  })
  expect(check('ios-aarch64')?.asset).toBeUndefined()
  expect(check('macos-x86_64')?.asset).toBeUndefined()
})

test('macOS uses only the matching archive with a valid digest', () => {
  const archives = ['aarch64', 'x64'].map((arch, i) => ({
    ...release.assets[1],
    size: 5000 + i,
    name: `ying-audio-player_0.2.0_macos-${arch}.app.tar.gz`
  }))
  const assets = [...release.assets, ...archives]
  expect(check('macos-x86_64', { assets })?.asset?.size).toBe(archives[1].size)
  expect(check('macos-aarch64', { assets: [...assets, archives[0]] })?.asset).toBeUndefined()
  expect(
    check('macos-aarch64', { assets: [...release.assets, { ...archives[0], digest: null }] })?.asset
  ).toBeUndefined()
})

for (const [target, name] of [
  ['windows-x86_64', names[0]],
  ['macos-aarch64', 'ying-audio-player_0.2.0_macos-aarch64.app.tar.gz']
]) {
  test(target + ' waits for confirmation and blocks repeated actions while restarting', async () => {
    let installs = 0
    let downloads = 0
    const updater = createUpdateStore({
      ...fixture(target),
      latest: async () => ({ ...release, assets: [{ ...release.assets[0], name }] }),
      download: async (_id, _version, asset) => {
        downloads++
        expect(asset).toEqual({ size: 1234, digest: 'sha256:' + 'ab'.repeat(32) })
      },
      install: async () => {
        installs++
        return 'restarting'
      }
    })
    await updater.check()
    await updater.download()
    expect(updater.store.getState().step).toBe('ready')
    expect(installs).toBe(0)
    await Promise.all([updater.install(), updater.install()])
    await updater.check()
    await updater.download()
    await updater.install()
    expect(installs).toBe(1)
    expect(downloads).toBe(1)
    expect(updater.store.getState().step).toBe('restarting')
  })
}

test('only newer stable releases are offered and version comparison is numeric', () => {
  expect(check('ios-aarch64', {}, '0.2.0')).toBeNull()
  expect(check('ios-aarch64', {}, '0.3.0')).toBeNull()
  expect(check('ios-aarch64', { tag_name: 'v0.10.0', body: null }, '0.9.0')?.version).toBe('0.10.0')
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v0.3.0-rc.1' },
    { tag_name: 'v0.3.0/other' },
    { tag_name: 'v0.03.1' }
  ]) {
    expect(() => check('windows-x86_64', change)).toThrow()
  }
})

test('missing, duplicate, ambiguous and unverified downloads are never offered', () => {
  const item = release.assets[0]
  for (const assets of [
    [],
    [item, item],
    [{ ...item, name: item.name + '.zip' }],
    [{ ...item, size: 0 }],
    [{ ...item, size: 512 * 1024 * 1024 + 1 }],
    [{ ...item, digest: null }],
    [{ ...item, digest: 'sha256:abc' }]
  ]) {
    const update = check('windows-x86_64', { assets })
    expect(update?.asset).toBeUndefined()
    expect(update?.warning).toBeTruthy()
  }
})
