import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import { canEditPhoto } from '../../utils/photoEditor.js'
import { compressDraftImage, isDraftImageFallback } from '../../utils/resizeUploadImage.js'
import {
  isImage,
  releaseAttachmentResources,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  editSource?: File
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

/** 草稿只保存在本次页面的内存中，独立于会话详情缓存；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/**
 * 整批校验通过后将附件加入本地草稿。
 * 图片先逐张压缩（串行，避免同时解码多张大图），单张失败回退原文件、不阻断整批；
 * 只有确实回退原图时调用 onFallback，界面据此只提示一次「已使用原图上传」。
 */
export const addDraftFiles = async (
  sessionId: string | null,
  files: File[],
  onFallback?: () => void,
  onAdded?: (items: DraftAttachment[]) => void
): Promise<TranslationMessage | null> => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, getDraft(sessionId).attachments.length)
  if (error) {
    return error
  }
  const prepared: File[] = []
  let fellBack = false
  for (const file of files) {
    let compressed = file
    try {
      compressed = await compressDraftImage(file)
    } catch {
      // 压缩函数内部已兜底解码失败，这里只兜未预期的异常，保持原图入草稿
      fellBack = true
    }
    if (isDraftImageFallback(compressed)) {
      fellBack = true
    }
    prepared.push(compressed)
  }
  const added = prepared.map(
    (file, index): DraftAttachment => ({
      id: createId(),
      file,
      isImage: isImage(resolveMimeType(file)),
      editSource:
        file !== files[index] && canEditPhoto(resolveMimeType(files[index]))
          ? files[index]
          : undefined,
    })
  )
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  if (fellBack) {
    onFallback?.()
  }
  onAdded?.(added)
  return null
}

export const replaceDraftPhoto = (
  sessionId: string | null,
  original: DraftAttachment,
  file: File
) => {
  const { attachments } = getDraft(sessionId)
  if (!attachments.includes(original)) {
    return { replaced: false } as const
  }
  const error = validateFiles([file], attachments.length - 1)
  if (error) {
    return { replaced: false, error } as const
  }
  const edited: DraftAttachment = { id: createId(), file, isImage: true }
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.map((item) => (item === original ? edited : item)),
  }))
  releaseAttachmentResources(original.id)
  return { replaced: true } as const
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, apiKey)
  }
}

/** 发送按钮和实际提交共用规则：有内容且附件就绪，由发送动作触发上传。 */
export const prepareDraftMessage = (draft: Draft, tasks: Record<string, UploadTask>) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (task && task.status !== 'done') {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: task?.serverId ?? null,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  // 先释放上传任务与预览缓存，再从草稿移除，避免缩略图/上传结果残留
  releaseAttachmentResources(attachment.id)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 释放一个草稿里所有附件登记的资源 */
const releaseDraftResources = (sessionId: string | null) => {
  for (const attachment of getDraft(sessionId).attachments) {
    releaseAttachmentResources(attachment.id)
  }
}

/** 发送成功后原件与 serverId 已交给会话，释放预览资源；撤销预览 URL 不会影响已入库的原件。 */
export const clearSentDraft = (sessionId: string | null) => {
  releaseDraftResources(sessionId)
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  releaseDraftResources(sessionId)
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    for (const attachment of draft.attachments) {
      releaseAttachmentResources(attachment.id)
    }
  }
  useDrafts.setState({ drafts: new Map() })
}
