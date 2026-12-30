import type { HttpRequest } from '@jying/http'
import type { GithubRelease } from '../types'

export default function (http: HttpRequest) {
  return {
    latestRelease() {
      return http.get<GithubRelease>('/releases/latest', { signal: AbortSignal.timeout(15000) })
    }
  }
}
