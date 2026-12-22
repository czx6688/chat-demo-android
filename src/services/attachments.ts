import { create } from 'zustand'
import type { LinkedMessage, TranslationMessage } from '../i18n/index.js'
import { isUploadImageOversized } from '../utils/resizeUploadImage.js'
import { uploadFile } from './api/client.js'
import { classifyApiError, getUploadErrorInfo, isRetryableApiError } from './api/errors.js'
import type { FilePurpose } from './api/types.js'
import { loadFile } from './chat/db.js'
import type { FileAttachment } from './chat/types.js'
import { ACCEPT_FILE_EXTS } from './uploadExts.js'

/** 允许上传的扩展名，按扩展名白名单过滤，清单见 uploadExts.ts */
export const ACCEPTED_EXTS = ACCEPT_FILE_EXTS
/** 选择文件对话框的过滤条件 */
export const ACCEPT = ACCEPTED_EXTS.map((ext) => `.${ext}`).join(',')
/** 单文件大小上限与 Files API 一致 */
export const MAX_SIZE_MB = 64
/** 按 user_data 上传的文件（纯文本、代码、表格、电子书）原文件上限更小 */
export const MAX_USER_DATA_SIZE_MB = 32
export const MAX_COUNT = 50
/** 同时上传的文件数 */
export const MAX_CONCURRENT = 3
export const MAX_HISTORY_UPLOADS = 6

/** 文件扩展名（小写，不含点）；没有扩展名时为空 */
export const getFileExt = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export const isAcceptedExt = (name: string) => ACCEPTED_EXTS.includes(getFileExt(name))

/** 需要服务端做版面解析的文档；其余非图片文件（纯文本、代码、表格、电子书）无需解析 */
const LAYOUT_RECOGNITION_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx'])

/** 上传时的 purpose：图片不传，PDF 与 Word、PPT 做版面解析，其余按 user_data 上传 */
export const getUploadPurpose = (name: string, isImage: boolean): FilePurpose | null => {
  if (isImage) {
    return null
  }
  return LAYOUT_RECOGNITION_EXTS.has(getFileExt(name)) ? 'rich_layout_recognition' : 'user_data'
}

/** 文件允许的最大体积（MB），按上传时的 purpose 区分 */
const getMaxSizeMB = (file: File) =>
  getUploadPurpose(file.name, isImage(resolveMimeType(file))) === 'user_data'
    ? MAX_USER_DATA_SIZE_MB
    : MAX_SIZE_MB

/** 添加前校验：格式 → 大小 → 数量，任一不满足即整批不添加 */
export const validateFiles = (files: File[], currentCount: number): TranslationMessage | null => {
  if (files.some((file) => !isAcceptedExt(file.name))) {
    return { key: 'uploadUnsupportedFormat' }
  }
  const oversized = files.find((file) => file.size > getMaxSizeMB(file) * 1024 * 1024)
  if (oversized) {
    return { key: 'uploadMaxMBSize', params: { size: getMaxSizeMB(oversized) } }
  }
  if (currentCount + files.length > MAX_COUNT) {
    return { key: 'uploadMaxFiles', params: { count: MAX_COUNT } }
  }
  return null
}

/**
 * 上传失败在附件上显示的文案：与设计稿状态对应的用具体原因，其余统一「上传失败」。
 * 服务端原文多为英文且较长，不直接展示。
 */
export const describeUploadError = (error: unknown): TranslationMessage => {
  if (classifyApiError(error) === 'serverBusy') {
    return { key: 'uploadServerBusy' }
  }
  if (getUploadErrorInfo(error)?.code === 'parseFailed') {
    return { key: 'uploadParseFailed' }
  }
  return { key: 'uploadFileStatusFailed' }
}

type NoticeListener = (notice: LinkedMessage) => void
const noticeListeners = new Set<NoticeListener>()

/** 订阅需要额外提示的上传失败（配额达到上限），由界面层转成 toast */
export const onUploadNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

/** 删除已上传文件的接口文档 */
const DELETE_FILE_DOCS_URL = 'https://api-docs.deepseek.com/api/delete-file'

/** 文件数或存储空间达到上限：附件上只放得下「上传失败」，原因另用 toast 说明并引导删除旧文件 */
export const describeUploadQuota = (error: unknown): LinkedMessage | undefined => {
  const info = getUploadErrorInfo(error)
  const link = { key: 'uploadDeleteFiles', href: DELETE_FILE_DOCS_URL } as const
  if (info?.code === 'fileCountLimit') {
    return { type: 'error', key: 'uploadFileCountLimit', params: { limit: info.limit ?? '' }, link }
  }
  if (info?.code === 'storageLimit') {
    return { type: 'error', key: 'uploadStorageLimit', params: { limit: info.limit ?? '' }, link }
  }
  return undefined
}

type Job = { run: () => Promise<void>; history: boolean }
const queue: Job[] = []
let running = 0
let draftsRunning = 0

const next = () => {
  while (running < MAX_HISTORY_UPLOADS) {
    // 长会话补传时给输入框的新文件优先分配空位。
    const draft = draftsRunning < MAX_CONCURRENT ? queue.findIndex((job) => !job.history) : -1
    const index = draft >= 0 ? draft : queue.findIndex((job) => job.history)
    if (index < 0) {
      return
    }
    const [job] = queue.splice(index, 1)
    running++
    if (!job.history) {
      draftsRunning++
    }
    void job.run().finally(() => {
      running--
      if (!job.history) {
        draftsRunning--
      }
      next()
    })
  }
}

/** 只给历史补传增加并发槽位。排队期间中止的任务不会发出请求。 */
const enqueueUpload = (
  apiKey: string,
  file: Blob,
  name: string,
  isImage: boolean,
  history: boolean,
  signal: AbortSignal
) =>
  new Promise<string>((resolve, reject) => {
    const run = async () => {
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      try {
        const body = file instanceof File ? file : new File([file], name, { type: file.type })
        resolve((await uploadFile(apiKey, body, getUploadPurpose(name, isImage), signal)).id)
      } catch (error) {
        reject(error)
      }
    }
    queue.push({ history, run })
    next()
  })

/**
 * 上传任务按附件的本地 id 登记：输入框选中即开始上传，全部成功后携带 serverId 发送，
 * 不会重复上传；导入的历史附件没有任务，发送前按本地原件补传。
 * 任务只在内存里，历史附件补传未完成时，刷新后会在下次请求前重新上传。
 */
export type UploadTask =
  | { status: 'uploading' }
  | { status: 'done'; serverId: string }
  | { status: 'error'; error: TranslationMessage; retryable: boolean }

type UploadState = { tasks: Record<string, UploadTask> }

export const useUploads = create<UploadState>(() => ({ tasks: {} }))

const setTask = (id: string, task: UploadTask | null) =>
  useUploads.setState((state) => ({
    tasks: task
      ? { ...state.tasks, [id]: task }
      : Object.fromEntries(Object.entries(state.tasks).filter(([key]) => key !== id)),
  }))

const pending = new Map<
  string,
  {
    promise: Promise<string>
    controller: AbortController
    owner?: AbortSignal
  }
>()

/** 前台接管后，离开会话不能再撤销这次发送仍需要的文件。 */
export const ongoingUpload = (id: string, owner?: AbortSignal) => {
  const current = pending.get(id)
  if (current && !owner) {
    current.owner = undefined
  }
  return current?.promise
}

export const endImagePreparation = (owner: AbortSignal, keep?: Set<string>) => {
  for (const [id, job] of pending) {
    if (job.owner === owner) {
      if (keep?.has(id)) {
        job.owner = undefined
      } else {
        cancelUpload(id)
      }
    }
  }
}

/** 开始（或复用进行中的）上传，返回服务端 file_id；失败时任务记为 error 并抛出原错误 */
export const uploadAttachment = (
  apiKey: string,
  id: string,
  blob: Blob,
  name: string,
  isImage: boolean,
  history = false,
  owner?: AbortSignal
): Promise<string> => {
  const current = ongoingUpload(id, owner)
  if (current) {
    return current
  }
  const controller = new AbortController()
  setTask(id, { status: 'uploading' })
  const promise = enqueueUpload(apiKey, blob, name, isImage, history, controller.signal)
    .then((serverId) => {
      controller.signal.throwIfAborted()
      setTask(id, { status: 'done', serverId })
      return serverId
    })
    .catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setTask(id, {
          status: 'error',
          error: describeUploadError(error),
          retryable: isRetryableApiError(error),
        })
        const notice = describeUploadQuota(error)
        if (notice && !pending.get(id)?.owner) {
          for (const listener of noticeListeners) {
            listener(notice)
          }
        }
      }
      throw error
    })
    .finally(() => {
      if (pending.get(id)?.controller === controller) {
        pending.delete(id)
      }
    })
  pending.set(id, { promise, controller, owner })
  return promise
}

export const cancelUpload = (id: string) => {
  pending.get(id)?.controller.abort()
  pending.delete(id)
  setTask(id, null)
}

/** 替换历史成功后旧任务不再可用，避免同名附件误用上一次导入的上传结果。 */
export const resetUploads = () => {
  for (const { controller } of pending.values()) {
    controller.abort()
  }
  pending.clear()
  useUploads.setState({ tasks: {} })
}

/** 附件预览地址登记表：附件 id → 当前预览地址，删除附件或清空草稿时统一释放 */
const viewUrls = new Map<string, string>()
/** 已撤销的预览地址：同一地址只撤销一次，避免重复调用 revokeObjectURL */
const revokedViewUrls = new Set<string>()

/** 撤销 blob: 预览地址；data: 地址等非 blob 资源只需丢弃引用，由 GC 回收 */
const revokeViewUrl = (url: string) => {
  if (!url.startsWith('blob:') || revokedViewUrls.has(url)) {
    return
  }
  // 去重集合按数量上限清理；清空后对旧地址重复撤销也只是空操作，不影响正确性
  if (revokedViewUrls.size >= 1024) {
    revokedViewUrls.clear()
  }
  revokedViewUrls.add(url)
  try {
    URL.revokeObjectURL(url)
  } catch {
    // 浏览器已释放该地址时忽略：释放失败不应影响删除附件
  }
}

/** 登记附件的预览地址；同一附件替换预览时先释放旧地址 */
export const registerAttachmentViewUrl = (id: string, url: string) => {
  const current = viewUrls.get(id)
  if (current && current !== url) {
    revokeViewUrl(current)
  }
  viewUrls.set(id, url)
}

/** 注销单个预览地址（预览组件卸载或替换时调用），不影响上传任务 */
export const unregisterAttachmentViewUrl = (id: string, url: string) => {
  if (viewUrls.get(id) === url) {
    viewUrls.delete(id)
  }
  // 只撤销这个组件自己创建的地址，即使登记表已被更新的地址覆盖
  revokeViewUrl(url)
}

/**
 * 释放附件的全部本地资源：取消/中止该 id 的上传任务、注销预览地址，
 * 并对 blob: 地址调用 URL.revokeObjectURL（data: 地址直接丢弃引用）。
 * 删除草稿附件、清空草稿或发送成功后调用；重复调用安全。
 */
export const releaseAttachmentResources = (id: string) => {
  cancelUpload(id)
  const url = viewUrls.get(id)
  if (!url) {
    return
  }
  viewUrls.delete(id)
  revokeViewUrl(url)
}

/** 检查旧图片的 file_id。超限返回 null 以触发补传，无法读取原件时保留原 ID。 */
export const checkImageFileIds = async (files: FileAttachment[], signal: AbortSignal) => {
  const checked = new Map<string, string | null>()
  for (const file of files) {
    if (!file.isImage || !file.serverId || file.imageSizeChecked || checked.has(file.id)) {
      continue
    }
    signal.throwIfAborted()
    const oversized = await loadFile(file.id)
      .then((blob) => blob && isUploadImageOversized(blob))
      .catch(() => undefined)
    if (oversized === undefined) {
      continue
    }
    signal.throwIfAborted()
    const task = useUploads.getState().tasks[file.id]
    if (oversized && task?.status === 'done' && task.serverId === file.serverId) {
      cancelUpload(file.id)
    }
    checked.set(file.id, oversized ? null : file.serverId)
  }
  return checked
}

/** 各扩展名对应的 MIME：部分系统（如 Windows）给不出 file.type，按扩展名补齐 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const VIEW_MIME_BY_EXT: Record<string, string> = {
  ...MIME_BY_EXT,
  apng: 'image/png',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  pjp: 'image/jpeg',
  pjpeg: 'image/jpeg',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  avif: 'image/avif',
  avifs: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

/** 展示附件时只按后缀确定类型。 */
export const getFileViewType = (name: string) => {
  const ext = getFileExt(name)
  return Object.hasOwn(VIEW_MIME_BY_EXT, ext) ? VIEW_MIME_BY_EXT[ext] : ''
}

/** 取文件的 MIME：优先用浏览器给出的类型，缺失时按扩展名推断 */
export const resolveMimeType = (file: File) => file.type || MIME_BY_EXT[getFileExt(file.name)] || ''

export const isImage = (mimeType: string) => mimeType.startsWith('image/')

/** 文件扩展名（大写），用于卡片元信息 */
export const getExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
}

export const formatSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
