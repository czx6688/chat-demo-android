import type { MouseEvent } from 'react'
import { isAndroid, saveAndroidFile } from '../../services/privateDevice.js'
import { showToast } from '../base/toastState.js'
import { translate } from '../../i18n/index.js'
import { useEffect, useState } from 'react'
import {
  getFileViewType,
  isImage,
  registerAttachmentViewUrl,
  unregisterAttachmentViewUrl,
} from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import { openImageViewer } from './imageViewerState.js'

const createViewUrl = (original: Blob, type: string) => {
  const blob = original.slice(0, original.size, type || 'application/octet-stream')
  if (type !== 'image/svg+xml') {
    return URL.createObjectURL(blob)
  }
  // SVG 缩略图用 data: 地址，单独打开图片时也与应用隔离。
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * 草稿传 File，已发送的附件传 IndexedDB 原件 ID。
 * 可选 cacheId 用于登记预览地址：删除草稿附件时可按 id 统一释放；不传时保持原有行为。
 */
export const useFileView = (source: File | string, name: string, cacheId?: string) => {
  const type = getFileViewType(name)
  const [state, setState] = useState<{ source: File | string; type: string; url: string | null }>()
  useEffect(() => {
    let active = true
    const original = typeof source === 'string' ? loadFile(source) : Promise.resolve(source)
    const pending = original
      .then((blob) => (active && blob ? createViewUrl(blob, type) : null))
      .catch(() => null)
    void pending.then((url) => {
      if (active) {
        if (url && cacheId) {
          registerAttachmentViewUrl(cacheId, url)
        }
        setState({ source, type, url })
      }
    })
    return () => {
      active = false
      void pending.then((url) => {
        if (!url) {
          return
        }
        if (cacheId) {
          // 登记过的地址交给缓存表统一释放，避免重复撤销
          unregisterAttachmentViewUrl(cacheId, url)
        } else if (url.startsWith('blob:')) {
          URL.revokeObjectURL(url)
        }
      })
    }
  }, [source, type, cacheId])

  const url = state?.source === source && state.type === type ? state.url : undefined
  const image = isImage(type)
  const openInTab = type === 'application/pdf' || (image && type !== 'image/svg+xml')
  if (isAndroid && url) {
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      // 图片改为应用内全屏预览：不会启动外部看图应用，App 保持前台，
      // 正在流式生成的回答不会因切后台被系统挂起（返回后也就不会误报网络异常）。
      if (image) {
        openImageViewer(url, name)
        return
      }
      const save = async () => {
        const blob = typeof source === 'string' ? await loadFile(source) : source
        if (blob) {
          await saveAndroidFile(name, blob.slice(0, blob.size, type || blob.type), openInTab)
        }
      }
      void save().catch(() => showToast(translate('fileActionFailed')))
    }
    return { url, image, link: { href: url, onClick } }
  }
  const action = openInTab ? { target: '_blank', rel: 'noreferrer' } : { download: name }
  return { url, image, link: url ? { href: url, ...action } : undefined }
}
