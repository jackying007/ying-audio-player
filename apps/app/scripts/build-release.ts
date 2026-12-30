import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const commands = {
  windows: ['build', '--bundles', 'nsis'],
  mac: ['build', '--bundles', 'app,dmg'],
  android: ['android', 'build', '--target', 'aarch64', '--apk'],
  ios: ['ios', 'build', '--no-sign']
}
type Platform = keyof typeof commands
type Artifact = { source: string; suffix: string }
type Config = { version: string; productName: string; identifier: string }

function run(cmd: string[], cwd: string, env = Bun.env) {
  const result = Bun.spawnSync(cmd, { cwd, env, stdio: ['inherit', 'inherit', 'inherit'] })
  if (!result.success) throw new Error(`${cmd[0]} 执行失败（${result.signalCode ?? result.exitCode}）`)
}

async function androidApk(dir: string, version: string, identifier: string) {
  // Gradle may reuse an up-to-date APK. Follow its release metadata instead of the file timestamp.
  const metadata = await Bun.file(join(dir, 'output-metadata.json')).json()
  if (metadata.applicationId !== identifier || metadata.variantName !== 'universalRelease')
    throw new Error(`Android 构建信息与 ${identifier} 的 universalRelease 不符`)
  if (!Array.isArray(metadata.elements) || metadata.elements.length !== 1)
    throw new Error(`无法唯一确定 Release APK：${dir}`)
  const { versionName, outputFile } = metadata.elements[0]
  if (versionName !== version) throw new Error(`APK 版本不符：期望 ${version}，实际 ${versionName}`)
  if (typeof outputFile !== 'string' || !/^[\w.-]+\.apk$/.test(outputFile) || outputFile.endsWith('-unsigned.apk'))
    throw new Error(`无效的 Release APK 文件名：${outputFile}`)
  return join(dir, outputFile)
}

function fingerprint(file: string) {
  const stat = statSync(file, { throwIfNoEntry: false, bigint: true })
  if (stat?.isFile() && stat.size > 0n) return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
}

// Tauri recreates desktop installers and unsigned IPAs. Ignore leftovers, even from the same version.
function buildOne(build: () => void, candidates: string[]) {
  const before = candidates.map(fingerprint)
  build()
  const matches = candidates.filter((source, i) => {
    const after = fingerprint(source)
    return after && after !== before[i]
  })
  if (matches.length !== 1)
    throw new Error(`应生成一个新的非空安装包，实际匹配 ${matches.length} 个。检查路径：${candidates.join('、')}`)
  return matches[0]
}

async function collectArtifacts(
  root: string,
  platform: Platform,
  config: Config,
  build: () => void
): Promise<Artifact[]> {
  const { version, productName, identifier } = config
  const bundle = join(root, 'target/release/bundle')
  const base = `${productName}_${version}`
  if (platform === 'android') {
    build()
    const dir = join(root, 'gen/android/app/build/outputs/apk/universal/release')
    return [{ source: await androidApk(dir, version, identifier), suffix: 'android-aarch64.apk' }]
  }
  if (platform === 'windows') {
    const source = buildOne(build, [join(bundle, 'nsis', `${base}_x64-setup.exe`)])
    return [{ source, suffix: 'windows-x64-setup.exe' }]
  }
  if (platform === 'ios') {
    const source = buildOne(build, [join(root, 'gen/apple/build/arm64', `${productName}.ipa`)])
    return [{ source, suffix: 'ios.ipa' }]
  }

  const dmg = buildOne(
    build,
    ['aarch64', 'x64'].map(arch => join(bundle, 'dmg', `${base}_${arch}.dmg`))
  )
  const arch = dmg.endsWith('_x64.dmg') ? 'x64' : 'aarch64'
  const cwd = join(bundle, 'macos')
  const app = `${productName}.app`
  if (!fingerprint(join(cwd, app, 'Contents/Info.plist'))) throw new Error(`缺少有效的应用包：${join(cwd, app)}`)
  // A linker-signed executable alone does not seal the app's Info.plist and resources.
  if (process.platform === 'darwin') run(['/usr/bin/codesign', '--verify', '--deep', '--strict', app], cwd)
  const archive = `${app}.tar.gz`
  // Preserve executable permissions inside the .app without macOS sidecar files.
  run(['tar', '-czf', archive, app], cwd, { ...Bun.env, COPYFILE_DISABLE: '1' })
  return [
    { source: dmg, suffix: `macos-${arch}.dmg` },
    { source: join(cwd, archive), suffix: `macos-${arch}.app.tar.gz` }
  ]
}

export async function buildRelease(
  appDir: string,
  platform: Platform,
  runTauri: (args: string[]) => void,
  args: string[] = []
) {
  const build = () => runTauri([...commands[platform], ...args])
  // Only collect the standard Release layout. Custom targets and configs may output a different package.
  if (args.some(arg => /^(--(help|version|debug|no-bundle|split-per-abi|config|target)(=|$)|-[hVdct])/.test(arg))) {
    build()
    return []
  }

  const root = join(appDir, 'src-tauri')
  const config: Config = await Bun.file(join(root, 'tauri.conf.json')).json()
  const { version } = config
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error(`无效的正式版本号：${version}`)
  const artifacts = await collectArtifacts(root, platform, config, build)
  const dir = join(appDir, 'release', version)
  const files = artifacts.map(({ source, suffix }) => {
    if (!fingerprint(source)) throw new Error(`构建产物不存在或为空：${source}`)
    return { source, name: `ying-audio-player_${version}_${suffix}` }
  })

  mkdirSync(dir, { recursive: true })
  const staging = mkdtempSync(join(dir, '.build-'))
  try {
    for (const { source, name } of files) await Bun.write(join(staging, name), Bun.file(source))
    for (const { name } of files) renameSync(join(staging, name), join(dir, name))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return files.map(({ name }) => join(dir, name))
}

async function main() {
  const [platform, ...args] = Bun.argv.slice(2)
  const appDir = join(import.meta.dir, '..')
  if (!Object.keys(commands).includes(platform)) throw new Error('请选择 windows、mac、android 或 ios')
  const files = await buildRelease(appDir, platform as Platform, command => run(['tauri', ...command], appDir), args)
  for (const file of files) console.log(`发布文件：${file}`)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
