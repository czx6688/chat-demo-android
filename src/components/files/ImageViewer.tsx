import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { closeImageViewer, useImageViewer } from './imageViewerState.js'
import styles from './ImageViewer.module.css'

const FIT = { scale: 1, x: 0, y: 0 }
const MAX_SCALE = 8
const ZOOM_STEP = 1.4
const ORIGIN = { x: 0, y: 0 }
type Point = typeof ORIGIN
type Transform = typeof FIT
type Size = { width: number; height: number }
type PointerSample = { start: Point; point: Point }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const limitScale = (scale: number) => Math.min(MAX_SCALE, Math.max(1, scale))
const limitOffset = (offset: number, imageSide: number, viewportSide: number) => {
  const maxOffset = Math.max(0, (imageSide - viewportSide) / 2)
  return Math.max(-maxOffset, Math.min(maxOffset, offset))
}
const relativeToCenter = (point: Point, element: HTMLElement) => {
  const rect = element.getBoundingClientRect()
  return { x: point.x - rect.left - rect.width / 2, y: point.y - rect.top - rect.height / 2 }
}

/**
 * 全屏图片预览。
 * 图片在应用内用浮层展示，不再启动外部看图应用：查看图片时本应用保持前台，
 * 正在流式生成的回答不会被切到后台中断。
 * 打开/关闭时由 imageViewerState 同步原生标记，Android 返回键由 MainActivity
 * 转发 `ds:close-image-preview` 事件到这里，只关闭浮层而不会退出应用。
 */
export const ImageViewer = () => {
  const image = useImageViewer((state) => state.image)
  return image ? <ViewingImage key={image.url} {...image} /> : null
}

const ViewingImage = ({ url, name }: { url: string; name: string }) => {
  const t = useTranslate()
  const viewport = useRef<HTMLDivElement>(null)
  const [viewportSize, setViewportSize] = useState<Size>({ width: 0, height: 0 })
  const [naturalSize, setNaturalSize] = useState<Size>({ width: 0, height: 0 })
  const [transform, setTransform] = useState(FIT)
  // Calculations use the latest transform even when Android batches several pointer events into a frame.
  const latest = useRef(FIT)
  const pointers = useRef(new Map<number, PointerSample>())
  const moved = useRef(false)
  const lastTap = useRef<{ time: number; point: Point } | null>(null)
  const fitRatio = Math.min(
    viewportSize.width / (naturalSize.width || 1),
    viewportSize.height / (naturalSize.height || 1)
  )
  const fitWidth = naturalSize.width * fitRatio
  const fitHeight = naturalSize.height * fitRatio

  useEffect(() => {
    const element = viewport.current
    if (!element) {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      setViewportSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    const onNativeClose = () => closeImageViewer()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeImageViewer()
      }
    }
    window.addEventListener('ds:close-image-preview', onNativeClose)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      observer.disconnect()
      window.removeEventListener('ds:close-image-preview', onNativeClose)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const applyTransform = useCallback(
    (next: Transform) => {
      const scale = limitScale(next.scale)
      const x = limitOffset(next.x, fitWidth * scale, viewportSize.width)
      const y = limitOffset(next.y, fitHeight * scale, viewportSize.height)
      const previous = latest.current
      if (scale !== previous.scale || x !== previous.x || y !== previous.y) {
        latest.current = { scale, x, y }
        setTransform(latest.current)
      }
    },
    [fitWidth, fitHeight, viewportSize.width, viewportSize.height]
  )

  useLayoutEffect(() => applyTransform(latest.current), [applyTransform])

  const scaleAt = useCallback(
    (scale: number, from = ORIGIN, to = from) => {
      const previous = latest.current
      const ratio = limitScale(scale) / previous.scale
      applyTransform({
        scale,
        x: to.x - (from.x - previous.x) * ratio,
        y: to.y - (from.y - previous.y) * ratio,
      })
    },
    [applyTransform]
  )

  useEffect(() => {
    const element = viewport.current
    if (!element) {
      return
    }
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
      const at = relativeToCenter({ x: event.clientX, y: event.clientY }, element)
      scaleAt(latest.current.scale * Math.exp(-delta / 300), at)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [scaleAt])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || pointers.current.size >= 2 || !fitWidth) {
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, { start: point, point })
    moved.current = pointers.current.size > 1
    if (moved.current) {
      lastTap.current = null
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = pointers.current.get(event.pointerId)
    if (!active) {
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    const previous = active.point
    active.point = point
    moved.current ||= distance(point, active.start) > 7
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1]
    if (other) {
      const before = relativeToCenter(midpoint(previous, other.point), event.currentTarget)
      const after = relativeToCenter(midpoint(point, other.point), event.currentTarget)
      const ratio = distance(point, other.point) / Math.max(1, distance(previous, other.point))
      scaleAt(latest.current.scale * ratio, before, after)
    } else {
      const { scale, x, y } = latest.current
      applyTransform({ scale, x: x + point.x - previous.x, y: y + point.y - previous.y })
    }
  }

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) {
      return
    }
    if (moved.current || event.type !== 'pointerup') {
      lastTap.current = null
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    const previous = lastTap.current
    if (previous && event.timeStamp - previous.time < 320 && distance(point, previous.point) < 32) {
      lastTap.current = null
      const at = relativeToCenter(point, event.currentTarget)
      scaleAt(latest.current.scale > 1 ? 1 : 2.5, at)
    } else {
      lastTap.current = { time: event.timeStamp, point }
    }
  }

  return (
    <div
      className={styles.mask}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-ds-image-preview="true"
      onClick={closeImageViewer}
    >
      <div className={styles.toolbar}>
        <span className={styles.name}>{name}</span>
        <button
          type="button"
          className={styles.close}
          aria-label={t('close')}
          onClick={closeImageViewer}
        >
          <IconCloseOutline16 />
        </button>
      </div>
      <div
        ref={viewport}
        className={styles.viewport}
        data-zoomed={transform.scale > 1 || undefined}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
      >
        <img
          className={styles.image}
          src={url}
          alt={name}
          draggable={false}
          style={{
            width: fitWidth || undefined,
            height: fitHeight || undefined,
            transform: `translate(-50%, -50%) translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
          }}
          onLoad={({ currentTarget }) =>
            setNaturalSize({
              width: currentTarget.naturalWidth,
              height: currentTarget.naturalHeight,
            })
          }
        />
      </div>
      <div className={styles.zoomTools} onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          aria-label={t('photoZoomOut')}
          disabled={transform.scale <= 1 || !fitWidth}
          onClick={() => scaleAt(latest.current.scale / ZOOM_STEP)}
        >
          −
        </button>
        <button
          type="button"
          aria-label={t('photoZoomReset')}
          disabled={transform.scale === 1 || !fitWidth}
          onClick={() => applyTransform(FIT)}
        >
          {Math.round(transform.scale * 100)}%
        </button>
        <button
          type="button"
          aria-label={t('photoZoomIn')}
          disabled={transform.scale >= MAX_SCALE || !fitWidth}
          onClick={() => scaleAt(latest.current.scale * ZOOM_STEP)}
        >
          +
        </button>
      </div>
    </div>
  )
}
