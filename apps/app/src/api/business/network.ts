import type { HttpRequest } from '@jying/http'
import { useNetworkSettings } from '@/store/network-settings'
import type { FileKind, NetworkAudio, NetworkFolder, NetworkMutationResult, UploadMetadata, UploadPlan } from '../types'

function mediaPath(url: string) {
  const prefix = `${useNetworkSettings.getState().serverUrl}/api`
  if (!url.startsWith(`${prefix}/`)) throw new Error('服务端地址已变更，请刷新网络列表')
  return url.slice(prefix.length)
}

export default function (http: HttpRequest) {
  return {
    listFolders() {
      return http.get<NetworkFolder[]>('/folder/list')
    },
    createFolder(name: string, signal?: AbortSignal) {
      return http.post<NetworkFolder>('/folder', { data: { name }, signal })
    },
    deleteFolder(id: number) {
      return http.delete<NetworkMutationResult>(`/folder/${id}`)
    },
    listAudios(folderId: string) {
      return http.get<NetworkAudio[]>('/audio/list', { query: { folderId } })
    },
    createUpload(folderId: number, data: UploadMetadata, signal?: AbortSignal) {
      return http.post<UploadPlan>('/upload', { data: { ...data, folderId }, signal })
    },
    checkUploads(folderId: number, audios: UploadMetadata[], signal?: AbortSignal) {
      return http.post<import('../types').UploadCheckResult[]>('/upload/check', { data: { folderId, audios }, signal })
    },
    uploadFile(id: string, kind: FileKind, body: Blob, signal?: AbortSignal) {
      return http.put<NetworkMutationResult>(`/upload/${encodeURIComponent(id)}/${kind}`, { body, signal })
    },
    commitUpload(id: string, signal?: AbortSignal) {
      return http.post<NetworkMutationResult>(`/upload/${encodeURIComponent(id)}/commit`, { signal })
    },
    async getAudio(url: string, signal?: AbortSignal) {
      return http.get(mediaPath(url), { responseType: 'arrayBuffer', signal })
    },
    async getLyrics(url: string, signal?: AbortSignal) {
      return http.get(mediaPath(url), { responseType: 'text', signal })
    },
    async getPsLyrics(url: string, signal: AbortSignal) {
      return http.get(mediaPath(url), { responseType: 'arrayBuffer', signal })
    },
    async getCover(url: string, signal?: AbortSignal) {
      return http.get(mediaPath(url), { responseType: 'blob', signal })
    }
  }
}
