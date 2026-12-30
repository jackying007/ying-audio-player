import { afterEach, beforeEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { buildRelease } from '../scripts/build-release'
import { resolveRelease } from '../src/lib/app-update'

let app: string
const product = '嘤嘤播放器'
const bundle = 'target/release/bundle'
const nsis = `${bundle}/nsis/${product}_0.2.0_x64-setup.exe`
const ipa = `gen/apple/build/arm64/${product}.ipa`
const apkDir = 'gen/android/app/build/outputs/apk/universal/release'
const outputFile = 'app-universal-release.apk'
const config = { version: '0.2.0', productName: product, identifier: 'ying.audio.player' }

function write(path: string, data = 'new') {
  const file = join(app, 'src-tauri', path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
  return file
}

function release(suffix: string, version = config.version) {
  return join(app, 'release', version, `ying-audio-player_${version}_${suffix}`)
}

function expectUpdatable(target: string, files: string[]) {
  const update = resolveRelease(
    {
      tag_name: 'v0.2.0',
      body: '',
      draft: false,
      prerelease: false,
      assets: files.map(file => ({ name: basename(file), size: 100, digest: 'sha256:' + 'ab'.repeat(32) }))
    },
    { version: '0.1.0', target }
  )
  expect(update?.asset).toBeDefined()
}

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), 'ying release-'))
  write('tauri.conf.json', JSON.stringify(config))
})
afterEach(() => rmSync(app, { recursive: true, force: true }))

test('NSIS uses the exact product name and replaces only its own copy', async () => {
  write(`${bundle}/nsis/ying-audio-player_0.2.0_windows-x64-setup.exe`, 'old')
  const dest = release('windows-x64-setup.exe')
  const files = await buildRelease(app, 'windows', args => {
    expect(args).toEqual(['build', '--bundles', 'nsis'])
    write(nsis)
  })
  expect(files).toEqual([dest])
  expectUpdatable('windows-x86_64', files)
  expect(await Bun.file(dest).text()).toBe('new')
  await Bun.write(release('ios.ipa'), 'keep')
  await buildRelease(app, 'windows', () => write(nsis, 'rebuilt'))
  expect(await Bun.file(dest).text()).toBe('rebuilt')
  expect(await Bun.file(join(app, 'src-tauri', nsis)).text()).toBe('rebuilt')
  expect(await Bun.file(release('ios.ipa')).text()).toBe('keep')
})

test('unsigned IPA uses the configured version and rejects an unchanged IPA after a version bump', async () => {
  const files = await buildRelease(app, 'ios', args => {
    expect(args).toEqual(['ios', 'build', '--no-sign'])
    write(ipa)
  })
  expect(files).toEqual([release('ios.ipa')])
  write('tauri.conf.json', JSON.stringify({ ...config, version: '1.12.3' }))
  await expect(buildRelease(app, 'ios', () => {})).rejects.toThrow('匹配 0')
  expect(await buildRelease(app, 'ios', () => write(ipa, 'updated'))).toEqual([release('ios.ipa', '1.12.3')])
  expect(await Bun.file(files[0]).text()).toBe('new')
})

function writeMacApp() {
  const contents = `${bundle}/macos/${product}.app/Contents`
  const plist = write(
    `${contents}/Info.plist`,
    `<plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>${config.identifier}</string>
      <key>CFBundleExecutable</key><string>player</string>
      <key>CFBundlePackageType</key><string>APPL</string>
    </dict></plist>`
  )
  if (process.platform === 'darwin') {
    const executable = join(dirname(plist), 'MacOS', 'player')
    mkdirSync(dirname(executable))
    copyFileSync('/usr/bin/true', executable)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', dirname(dirname(plist))], { stdio: 'pipe' })
  }
}

for (const arch of ['aarch64', 'x64']) {
  test(`macOS ${arch} publishes a DMG and a tarball with one .app root`, async () => {
    const appName = `${product}.app`
    const other = arch === 'x64' ? 'aarch64' : 'x64'
    write(`${bundle}/dmg/${product}_0.2.0_${other}.dmg`, 'old')
    const files = await buildRelease(app, 'mac', args => {
      expect(args).toEqual(['build', '--bundles', 'app,dmg'])
      write(`${bundle}/dmg/${product}_0.2.0_${arch}.dmg`)
      writeMacApp()
    })
    expect(files).toEqual([release(`macos-${arch}.dmg`), release(`macos-${arch}.app.tar.gz`)])
    expectUpdatable(arch === 'x64' ? 'macos-x86_64' : 'macos-aarch64', files)
    const archive = join(app, 'src-tauri', bundle, 'macos', `${appName}.tar.gz`)
    const bytes = await Bun.file(files[1]).bytes()
    expect(bytes).toEqual(await Bun.file(archive).bytes())
    const entries = [...(await new Bun.Archive(bytes).files()).keys()]
    expect(entries).toContain(`${appName}/Contents/Info.plist`)
    if (process.platform === 'darwin') expect(entries).toContain(`${appName}/Contents/_CodeSignature/CodeResources`)
    expect(entries.every(entry => entry.startsWith(appName + '/'))).toBe(true)
  })
}

test.if(process.platform === 'darwin')('macOS rejects an invalid signature before publishing either file', async () => {
  await expect(
    buildRelease(app, 'mac', () => {
      write(`${bundle}/dmg/${product}_0.2.0_aarch64.dmg`)
      writeMacApp()
      write(`${bundle}/macos/${product}.app/Contents/Resources/extra`)
    })
  ).rejects.toThrow('codesign')
  expect(existsSync(join(app, 'release'))).toBe(false)
})

test('macOS rejects two new DMGs with different architectures', async () => {
  const dmg = (arch: string) => write(`${bundle}/dmg/${product}_0.2.0_${arch}.dmg`, arch)
  await expect(
    buildRelease(app, 'mac', () => {
      dmg('x64')
      dmg('aarch64')
    })
  ).rejects.toThrow('匹配 2')
  expect(existsSync(join(app, 'release'))).toBe(false)
})

test('macOS never publishes the DMG without the corresponding app', async () => {
  await expect(buildRelease(app, 'mac', () => write(`${bundle}/dmg/${product}_0.2.0_x64.dmg`))).rejects.toThrow(
    '应用包'
  )
  expect(existsSync(join(app, 'release'))).toBe(false)
})

function metadata(elements: unknown[]) {
  write(
    `${apkDir}/output-metadata.json`,
    JSON.stringify({
      variantName: 'universalRelease',
      applicationId: config.identifier,
      elements
    })
  )
}

test('Android selects the APK reported by Gradle even for an up-to-date build', async () => {
  metadata([{ versionName: config.version, outputFile }])
  write(`${apkDir}/${outputFile}`)
  write(`${apkDir}/other.apk`, 'old')
  const files = await buildRelease(
    app,
    'android',
    args => expect(args).toEqual(['android', 'build', '--target', 'aarch64', '--apk', '--ci']),
    ['--ci']
  )
  expect(files).toEqual([release('android-aarch64.apk')])
  expect(await Bun.file(files[0]).text()).toBe('new')
  expectUpdatable('android-aarch64', files)
})

test('help and nonstandard Android builds do not publish a previous Release APK', async () => {
  metadata([{ versionName: config.version, outputFile }])
  write(`${apkDir}/${outputFile}`, 'previous')
  for (const flag of ['--help', '-d', '--debug', '--split-per-abi', '--config=other.json', '--target=x86_64']) {
    let command: string[] = []
    const files = await buildRelease(
      app,
      'android',
      args => {
        command = args
      },
      [flag]
    )
    expect(command).toEqual(['android', 'build', '--target', 'aarch64', '--apk', flag])
    expect(files).toEqual([])
  }
  expect(existsSync(join(app, 'release'))).toBe(false)
})

test('rejects a non-release version before invoking Tauri', async () => {
  write('tauri.conf.json', JSON.stringify({ ...config, version: '0.2.0-beta.1' }))
  await expect(buildRelease(app, 'windows', () => write(nsis))).rejects.toThrow('正式版本号')
  expect(existsSync(join(app, 'src-tauri', nsis))).toBe(false)
})

test('Android refuses stale, ambiguous, missing or invalid APKs', async () => {
  const run = () => buildRelease(app, 'android', () => {})
  const apk = { versionName: config.version, outputFile }
  metadata([{ ...apk, versionName: '0.1.0' }])
  await expect(run()).rejects.toThrow('版本不符')
  metadata([apk, apk])
  await expect(run()).rejects.toThrow('唯一')
  metadata([{ ...apk, outputFile: '../other.apk' }])
  await expect(run()).rejects.toThrow('文件名')
  metadata([apk])
  await expect(run()).rejects.toThrow('不存在')
  write(`${apkDir}/${outputFile}`, '')
  await expect(run()).rejects.toThrow('为空')
  expect(existsSync(join(app, 'release'))).toBe(false)
})

test('failed builds and missing outputs leave the previous release intact', async () => {
  const [file] = await buildRelease(app, 'windows', () => write(nsis, 'previous'))
  await expect(
    buildRelease(app, 'windows', () => {
      write(nsis, 'partial')
      throw new Error('build failed')
    })
  ).rejects.toThrow('build failed')
  await expect(buildRelease(app, 'windows', () => {})).rejects.toThrow('匹配 0')
  expect(await Bun.file(file).text()).toBe('previous')
  expect(readdirSync(dirname(file))).toEqual([basename(file)])
})
