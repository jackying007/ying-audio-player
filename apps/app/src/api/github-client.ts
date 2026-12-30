import { HttpRequest } from '@jying/http'
import { HttpError } from './http-error'

export const githubHttp = new HttpRequest({
  baseURL: 'https://api.github.com/repos/jackying007/ying-audio-player',
  logError: false
})

githubHttp.addHooks({
  afterError: async response =>
    new HttpError(
      [403, 429].includes(response.status) ? 'GitHub 限制了本次请求，请稍后重试' : `无法检查更新 (${response.status})`,
      { status: response.status, statusText: response.statusText }
    )
})
