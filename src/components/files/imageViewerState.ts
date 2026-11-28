import { create } from 'zustand'
import { isAndroid, privateDevice } from '../../services/privateDevice.js'

type ViewingImage = { url: string; name: string }

/**
 * 应用内图片预览状态。
 * 通过应用内浮层查看图片，而不是启动外部看图应用，避免 App 被切到后台、
 * 正在进行的流式回复被系统挂起或连接中断（返回后误报“网络异常”）。
 * 打开/关闭时同步原生标记，Android 返回键据此只关闭浮层而不是退出应用。
 */
export const useImageViewer = create<{ image: ViewingImage | null }>(() => ({ image: null }))

export const openImageViewer = (url: string, name: string) => {
  useImageViewer.setState({ image: { url, name } })
  if (isAndroid) {
    void privateDevice.setImagePreviewOpen({ open: true }).catch(() => {})
  }
}

export const closeImageViewer = () => {
  useImageViewer.setState({ image: null })
  if (isAndroid) {
    void privateDevice.setImagePreviewOpen({ open: false }).catch(() => {})
  }
}
