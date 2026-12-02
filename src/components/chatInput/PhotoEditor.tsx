import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { isAndroid, privateDevice } from '../../services/privateDevice.js'
import {
  limitPoint,
  loadPhoto,
  paintPhoto,
  paintStroke,
  photoContext,
  photoCrop,
  pixelatePhoto,
  savePhoto,
  type Crop,
  type PhotoEdit,
  type PhotoSize,
  type Point,
  type Stroke,
} from './photoEdits.js'
import styles from './PhotoEditor.module.css'

const tools = [
  ['crop', 'photoCrop'],
  ['rotate', 'photoRotate'],
  ['mosaic', 'photoMosaic'],
  ['draw', 'photoDraw'],
  ['text', 'photoText'],
] as const satisfies readonly (readonly [string, TranslationKey])[]
const colors = ['#ffffff', '#141414', '#ff626b', '#ffd25d', '#50d897', '#65a8ff']
type Tool = (typeof tools)[number][0]
type Gesture =
  | { pointer: number; start: Point; kind: 'crop' }
  | { pointer: number; stroke: Stroke; pixels?: HTMLCanvasElement; kind: 'stroke' }

export const PhotoEditor = ({
  file,
  onClose,
  onSave,
}: {
  file: File
  onClose: () => void
  onSave: (file: File) => TranslationMessage | undefined
}) => {
  const t = useTranslate()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const photoRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const savingRef = useRef(false)
  const [base, setBase] = useState<HTMLCanvasElement>()
  const [bounds, setBounds] = useState<PhotoSize>({ width: 0, height: 0 })
  const [size, setSize] = useState<PhotoSize>({ width: 1, height: 1 })
  const [tool, setTool] = useState<Tool>('crop')
  const [edits, setEdits] = useState<PhotoEdit[]>([])
  const [cursor, setCursor] = useState(0)
  const [crop, setCrop] = useState<Crop>()
  const [color, setColor] = useState('#ff626b')
  const [brush, setBrush] = useState(2)
  const [caption, setCaption] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<TranslationMessage>()

  useEffect(() => {
    const dialog = dialogRef.current
    const area = areaRef.current
    if (!dialog || !area) {
      return
    }
    dialog.showModal()
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        const { width, height } = entry.contentRect
        setBounds({ width, height })
      }
    })
    observer.observe(area)
    const close = () => {
      if (!savingRef.current) {
        onClose()
      }
    }
    window.addEventListener('ds:close-image-preview', close)
    if (isAndroid) {
      void privateDevice.setImagePreviewOpen({ open: true }).catch(() => {})
    }
    return () => {
      observer.disconnect()
      window.removeEventListener('ds:close-image-preview', close)
      dialog.close()
      if (isAndroid) {
        void privateDevice.setImagePreviewOpen({ open: false }).catch(() => {})
      }
    }
  }, [onClose])

  useEffect(() => {
    let active = true
    void loadPhoto(file).then(
      (image) => {
        if (active) {
          setBase(image)
        }
      },
      () => {
        if (active) {
          setError({ key: 'photoEditUnavailable' })
        }
      }
    )
    return () => {
      active = false
    }
  }, [file])

  useLayoutEffect(() => {
    const photo = photoRef.current
    if (photo && base) {
      paintPhoto(photo, base, edits.slice(0, cursor))
      setSize({ width: photo.width, height: photo.height })
    }
  }, [base, edits, cursor])

  const scale = Math.min(bounds.width / size.width, bounds.height / size.height)
  const display = { width: size.width * scale, height: size.height * scale }
  const width = Math.max(1, Math.round(Math.min(size.width, size.height) * (0.012 + brush * 0.012)))
  const canUseCrop = crop && (crop.width < size.width || crop.height < size.height)
  const clearOverlay = () => {
    const canvas = overlayRef.current
    if (canvas) {
      photoContext(canvas).clearRect(0, 0, canvas.width, canvas.height)
    }
  }
  const record = (edit: PhotoEdit) => {
    setEdits([...edits.slice(0, cursor), edit])
    setCursor(cursor + 1)
    setCrop(undefined)
    setError(undefined)
  }

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return limitPoint(
      {
        x: ((event.clientX - box.left) * size.width) / box.width,
        y: ((event.clientY - box.top) * size.height) / box.height,
      },
      size
    )
  }
  const placeText = (at: Point) => {
    const value = caption.trim()
    if (!value) {
      return
    }
    record({ kind: 'text', at, value, size: Math.max(12, width * 2), color })
    setCaption('')
  }
  const beginPointer = (event: PointerEvent<HTMLDivElement>) => {
    const photo = photoRef.current
    const overlay = overlayRef.current
    if (!photo || !overlay || !base || saving || gesture.current || event.button !== 0) {
      return
    }
    const at = point(event)
    if (tool === 'text') {
      placeText(at)
      return
    }
    if (tool === 'crop') {
      const handle = (event.target as HTMLElement).dataset.corner
      const start =
        crop && handle
          ? {
              x: handle.includes('left') ? crop.x + crop.width : crop.x,
              y: handle.includes('top') ? crop.y + crop.height : crop.y,
            }
          : at
      gesture.current = { kind: 'crop', pointer: event.pointerId, start }
      if (!handle) {
        setCrop(undefined)
      }
    } else if (tool === 'draw' || tool === 'mosaic') {
      const stroke = {
        kind: tool,
        points: [at],
        width: tool === 'mosaic' ? width * 2 : width,
        color,
      }
      const pixels = tool === 'mosaic' ? pixelatePhoto(photo, stroke.width) : undefined
      gesture.current = { kind: 'stroke', pointer: event.pointerId, stroke, pixels }
      paintStroke(overlay, stroke, pixels)
    } else {
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const movePointer = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    const canvas = overlayRef.current
    if (!current || current.pointer !== event.pointerId || !canvas) {
      return
    }
    const at = point(event)
    if (current.kind === 'crop') {
      setCrop(photoCrop(current.start, at, size))
    } else {
      const previous = current.stroke.points.at(-1)
      if (previous && Math.hypot(at.x - previous.x, at.y - previous.y) < 1) {
        return
      }
      current.stroke.points.push(at)
      clearOverlay()
      paintStroke(canvas, current.stroke, current.pixels)
    }
  }
  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) {
      return
    }
    gesture.current = null
    clearOverlay()
    if (event.type !== 'pointerup') {
      return
    }
    if (current.kind === 'stroke') {
      record(current.stroke)
    } else {
      const at = point(event)
      if (Math.hypot(current.start.x - at.x, current.start.y - at.y) >= 2) {
        setCrop(photoCrop(current.start, at, size))
      }
    }
  }
  const finish = async () => {
    const photo = photoRef.current
    const dialog = dialogRef.current
    if (!photo || !dialog || savingRef.current || gesture.current) {
      return
    }
    if (!cursor && !canUseCrop) {
      onClose()
      return
    }
    if (!base) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(undefined)
    try {
      const canvas = canUseCrop ? document.createElement('canvas') : photo
      if (canUseCrop) {
        paintPhoto(canvas, base, [...edits.slice(0, cursor), { kind: 'crop', crop }])
      }
      const edited = await savePhoto(canvas, file)
      if (!dialog.isConnected || !dialog.open) {
        return
      }
      const failure = onSave(edited)
      if (failure) {
        setError(failure)
      } else {
        onClose()
      }
    } catch {
      setError({ key: 'photoEditFailed' })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.editor}
      aria-label={t('photoEdit')}
      data-ds-image-preview
      onCancel={(event) => {
        event.preventDefault()
        if (!savingRef.current) {
          onClose()
        }
      }}
    >
      <header className={styles.header}>
        <button type="button" disabled={saving} onClick={onClose}>
          {t('cancel')}
        </button>
        <span title={file.name}>{file.name}</span>
        <button
          type="button"
          className={styles.done}
          disabled={saving}
          onClick={() => void finish()}
        >
          {t('photoDone')}
        </button>
      </header>
      <div ref={areaRef} className={styles.area}>
        <div
          className={styles.viewport}
          style={display}
          onPointerDown={beginPointer}
          onPointerMove={movePointer}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onLostPointerCapture={endPointer}
        >
          <canvas ref={photoRef} className={styles.photo} aria-label={t('photoPreview')} />
          <canvas
            ref={overlayRef}
            className={styles.overlay}
            width={size.width}
            height={size.height}
            aria-hidden
          />
          {tool === 'crop' && crop && (
            <div
              className={styles.crop}
              style={{
                left: `${(100 * crop.x) / size.width}%`,
                top: `${(100 * crop.y) / size.height}%`,
                width: `${(100 * crop.width) / size.width}%`,
                height: `${(100 * crop.height) / size.height}%`,
              }}
            >
              {['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((corner) => (
                <span key={corner} data-corner={corner} className={styles.handle} />
              ))}
            </div>
          )}
        </div>
        {!base && !error && (
          <p className={styles.loading} role="status">
            {t('photoOpening')}
          </p>
        )}
      </div>
      <footer className={styles.footer}>
        {error && (
          <div className={styles.error} role="alert">
            {t(error.key, error.params)}
          </div>
        )}
        <fieldset className={styles.controls} disabled={saving || !base}>
          {tool === 'crop' && (
            <div className={styles.row}>
              <span>{t('photoCropHint')}</span>
              <button
                type="button"
                disabled={!canUseCrop}
                onClick={() => crop && record({ kind: 'crop', crop })}
              >
                {t('photoApplyCrop')}
              </button>
            </div>
          )}
          {tool === 'rotate' && (
            <div className={styles.row}>
              <button type="button" onClick={() => record({ kind: 'rotate', direction: -1 })}>
                {t('photoRotateLeft')}
              </button>
              <button type="button" onClick={() => record({ kind: 'rotate', direction: 1 })}>
                {t('photoRotateRight')}
              </button>
            </div>
          )}
          {tool === 'text' && (
            <div className={styles.row}>
              <input
                aria-label={t('photoText')}
                placeholder={t('photoTextHint')}
                maxLength={100}
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
              />
              <button
                type="button"
                disabled={!caption.trim()}
                onClick={() => placeText({ x: size.width / 4, y: size.height / 2 })}
              >
                {t('photoAddText')}
              </button>
            </div>
          )}
          {(tool === 'mosaic' || tool === 'draw' || tool === 'text') && (
            <div className={styles.row}>
              {tool !== 'mosaic' && (
                <input
                  type="color"
                  list="photo-colors"
                  aria-label={t('photoColor')}
                  value={color}
                  onChange={(event) => setColor(event.target.value)}
                />
              )}
              <datalist id="photo-colors">
                {colors.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <label>
                {t('photoSize')}{' '}
                <input
                  type="range"
                  min={1}
                  max={5}
                  value={brush}
                  onChange={(event) => setBrush(event.target.valueAsNumber)}
                />
              </label>
            </div>
          )}
          <div className={styles.toolbar}>
            {tools.map(([value, key]) => (
              <button
                key={value}
                type="button"
                aria-pressed={tool === value}
                onClick={() => {
                  setTool(value)
                  setCrop(undefined)
                }}
              >
                {t(key)}
              </button>
            ))}
          </div>
          <div className={styles.history}>
            <button
              type="button"
              disabled={!cursor}
              onClick={() => {
                setCrop(undefined)
                setCursor(cursor - 1)
              }}
            >
              {t('photoUndo')}
            </button>
            <button
              type="button"
              disabled={cursor >= edits.length}
              onClick={() => {
                setCrop(undefined)
                setCursor(cursor + 1)
              }}
            >
              {t('photoRedo')}
            </button>
          </div>
        </fieldset>
      </footer>
    </dialog>
  )
}
