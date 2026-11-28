import { useEffect } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { closeImageViewer, useImageViewer } from './imageViewerState.js'
import styles from './ImageViewer.module.css'

/**
 * 全屏图片预览。
 * 图片在应用内用浮层展示，不再启动外部看图应用：查看图片时本应用保持前台，
 * 正在流式生成的回答不会被切到后台中断。
 * 打开/关闭时由 imageViewerState 同步原生标记，Android 返回键由 MainActivity
 * 转发 `ds:close-image-preview` 事件到这里，只关闭浮层而不会退出应用。
 */
export const ImageViewer = () => {
  const t = useTranslate()
  const image = useImageViewer((state) => state.image)

  useEffect(() => {
    if (!image) {
      return
    }
    const onNativeClose = () => closeImageViewer()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeImageViewer()
      }
    }
    window.addEventListener('ds:close-image-preview', onNativeClose)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('ds:close-image-preview', onNativeClose)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [image])

  if (!image) {
    return null
  }

  return (
    <div
      className={styles.mask}
      role="dialog"
      aria-modal="true"
      aria-label={image.name}
      data-ds-image-preview="true"
      onClick={closeImageViewer}
    >
      <div className={styles.toolbar}>
        <span className={styles.name}>{image.name}</span>
        <button
          type="button"
          className={styles.close}
          aria-label={t('close')}
          onClick={closeImageViewer}
        >
          <IconCloseOutline16 />
        </button>
      </div>
      <img
        className={styles.image}
        src={image.url}
        alt={image.name}
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  )
}
