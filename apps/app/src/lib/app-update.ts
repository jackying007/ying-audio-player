import type { GithubRelease } from '@/api/types'

export const releasesUrl = 'https://github.com/jackying007/ying-audio-player/releases'
export type Build = { target: string; version: string }
export type Update = {
  version: string
  url: string
  notes: string
  asset?: { size: number; digest: string }
  warning?: string
}

const suffixes = new Map([
  ['windows-x86_64', 'windows-x64-setup.exe'],
  ['macos-aarch64', 'macos-aarch64.app.tar.gz'],
  ['macos-x86_64', 'macos-x64.app.tar.gz'],
  ['android-aarch64', 'android-aarch64.apk']
])

function parseVersion(version: string) {
  const parts = version.split('.').map(Number)
  if (parts.length !== 3 || !parts.every(n => Number.isSafeInteger(n) && n >= 0) || parts.join('.') !== version)
    throw new Error('无法识别版本号')
  return parts
}

export function resolveRelease(release: GithubRelease, build: Build): Update | null {
  if (
    release?.draft !== false ||
    release.prerelease !== false ||
    typeof release.tag_name !== 'string' ||
    !release.tag_name.startsWith('v') ||
    !Array.isArray(release.assets)
  )
    throw new Error('未获取到有效的 GitHub 正式版')
  const version = release.tag_name.slice(1)
  const current = parseVersion(build.version)
  const remote = parseVersion(version)
  const difference = remote.findIndex((n, i) => n !== current[i])
  if (difference < 0 || remote[difference] < current[difference]) return null

  const update: Update = {
    version,
    url: releasesUrl + '/tag/v' + version,
    notes: typeof release.body === 'string' ? release.body.trim() : ''
  }
  if (build.target.startsWith('ios-')) return update
  const suffix = suffixes.get(build.target)
  const name = 'ying-audio-player_' + version + '_' + suffix
  const assets = release.assets.filter(asset => asset?.name === name)
  if (!suffix || assets.length !== 1) return { ...update, warning: '无法唯一匹配当前设备的安装包，请查看发布页。' }
  const { size, digest } = assets[0]
  if (!Number.isSafeInteger(size) || size <= 0 || typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest))
    return { ...update, warning: '安装包缺少有效的大小或 SHA-256 校验信息，无法下载。' }
  if (size > 512 * 1024 * 1024) return { ...update, warning: '安装包超过 512 MiB，请查看发布页。' }
  return { ...update, asset: { size, digest } }
}
