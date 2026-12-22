import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { resolveMimeType } from '../../services/attachments.js'
import { isAndroid, privateDevice } from '../../services/privateDevice.js'
import {
  IconChevronRightOutline14,
  IconEditOutline16,
  IconRefreshOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import {
  cropPhoto,
  exportPhoto,
  flipPhoto,
  initialPhotoEdit,
  makePhotoRenderer,
  openPhoto,
  photoLabelBounds,
  photoLabelSizeFactor,
  photoSourceScale,
  rotatePhoto,
  toPhotoPoint,
  type Crop,
  type Mark,
  type PhotoEdit,
  type PhotoLabel,
  type Point,
} from '../../utils/photoEditor.js'
import { PhotoRange } from './PhotoRange.js'
import { PhotoTextPanel } from './PhotoTextPanel.js'
import styles from './PhotoEditor.module.css'

type Tool = 'crop' | 'rotate' | 'adjust' | 'draw' | 'text' | 'mosaic'
const tools = ['crop', 'rotate', 'adjust', 'draw', 'text', 'mosaic'] as const
const labels = {
  crop: 'photoCrop',
  rotate: 'photoRotate',
  adjust: 'photoAdjust',
  mosaic: 'photoMosaic',
  draw: 'photoDraw',
  text: 'photoText',
} as const
const toneLabels = {
  brightness: 'photoBrightness',
  contrast: 'photoContrast',
  saturation: 'photoSaturation',
} as const
const colors = ['#ffffff', '#101010', '#ff574c', '#ffd05c', '#54de9a', '#67aaff']
const ratios = [
  [0, ''],
  [1, '1:1'],
  [4 / 3, '4:3'],
  [3 / 4, '3:4'],
  [16 / 9, '16:9'],
] as const
const cropHandles = ['nw', 'ne', 'sw', 'se'] as const
type CropHandle = (typeof cropHandles)[number] | 'move'
type TextSession = { index: number | null; label: PhotoLabel }
type Drag = { pointer: number; start: Point } & (
  | { kind: 'crop'; handle: CropHandle; initial: Crop; previous: Crop | null; next?: Crop }
  | { kind: 'stroke'; mark: Extract<Mark, { points: Point[] }> }
  | {
      kind: 'label'
      index: number | null
      anchor: Point
      label: PhotoLabel
      next?: PhotoLabel
      moved?: boolean
    }
)
const fullCrop: Crop = { x: 0, y: 0, width: 1, height: 1 }
const clamp = (n: number, low = 0, high = 1) => Math.min(high, Math.max(low, n))

const adjustCrop = (
  initial: Crop,
  handle: CropHandle,
  dx: number,
  dy: number,
  edit: PhotoEdit,
  aspect: number
): Crop => {
  if (handle === 'move') {
    return {
      ...initial,
      x: clamp(initial.x + dx, 0, 1 - initial.width),
      y: clamp(initial.y + dy, 0, 1 - initial.height),
    }
  }

  const west = handle.endsWith('w')
  const north = handle.startsWith('n')
  const anchorX = west ? initial.x + initial.width : initial.x
  const anchorY = north ? initial.y + initial.height : initial.y
  const maxWidth = west ? anchorX : 1 - anchorX
  const maxHeight = north ? anchorY : 1 - anchorY
  const desiredWidth = initial.width + (west ? -dx : dx)
  const desiredHeight = initial.height + (north ? -dy : dy)
  let width = clamp(desiredWidth, Math.min(maxWidth, 1 / edit.width), maxWidth)
  let height = clamp(desiredHeight, Math.min(maxHeight, 1 / edit.height), maxHeight)
  if (aspect) {
    const ratio = (aspect * edit.height) / edit.width
    const limit = Math.min(maxWidth, maxHeight * ratio)
    const desired =
      Math.abs(dx * edit.width) >= Math.abs(dy * edit.height) ? desiredWidth : desiredHeight * ratio
    width = clamp(desired, Math.min(limit, Math.max(1 / edit.width, ratio / edit.height)), limit)
    height = width / ratio
  }
  return {
    x: west ? anchorX - width : anchorX,
    y: north ? anchorY - height : anchorY,
    width,
    height,
  }
}
const toolIcons = {
  crop: <span className={styles.cropGlyph} />,
  rotate: <IconRefreshOutline16 />,
  adjust: <IconSettingsOutline16 />,
  draw: <IconEditOutline16 />,
  text: <span className={styles.textGlyph}>T</span>,
  mosaic: <span className={styles.mosaicGlyph} />,
}

export function PhotoEditor({
  file,
  onClose,
  onSave,
}: {
  file: File
  onClose: () => void
  onSave: (edited: File) => boolean
}) {
  const t = useTranslate()
  const dialog = useRef<HTMLDialogElement>(null)
  const alive = useRef(false)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [error, setError] = useState<'photoEditorUnavailable' | 'photoEditorSaveFailed' | null>(
    null
  )
  const [saving, setSaving] = useState(false)
  const [edits, setEdits] = useState<PhotoEdit[]>([])
  const edit = edits.at(-1)
  const [tool, setTool] = useState<Tool>('crop')
  const [cropSelection, setCropSelection] = useState<Crop | null>(null)
  const [cropPreset, setCropPreset] = useState<Crop | null>(null)
  const [aspect, setAspect] = useState(0)
  const [showWholePhoto, setShowWholePhoto] = useState(false)
  const [angle, setAngle] = useState(0)
  const [tone, setTone] = useState<PhotoEdit['tone']>()
  const [toneControl, setToneControl] = useState<keyof PhotoEdit['tone']>('brightness')
  const [textSession, setTextSession] = useState<TextSession | null>(null)
  const [selectedLabel, setSelectedLabel] = useState<number | null>(null)
  const [movingLabel, setMovingLabel] = useState<TextSession | null>(null)
  const [color, setColor] = useState(colors[0])
  const [size, setSize] = useState(50)
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const labelGuide = useRef<HTMLDivElement>(null)
  const textInput = useRef<HTMLTextAreaElement>(null)
  const lastLabelTap = useRef<{ index: number; x: number; y: number; time: number } | null>(null)
  const drag = useRef<Drag | null>(null)
  const renderer = useRef<ReturnType<typeof makePhotoRenderer> | null>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  const mime = resolveMimeType(file)
  const sizeInPixels = edit ?? { width: 1, height: 1 }
  const { width: photoWidth, height: photoHeight } = sizeInPixels
  const shape = Math.max(photoWidth / photoHeight, photoHeight / photoWidth)
  const longCrop = tool === 'crop' && shape >= 4
  const detailed = longCrop && !showWholePhoto && cropPreset !== fullCrop
  const verticalPhoto = photoHeight > photoWidth
  const fitX = box.width / photoWidth
  const fitY = box.height / photoHeight
  // Keep all four preset corners visible on a long photo without changing zoom during a drag.
  const presetFit = cropPreset
    ? Math.min(fitX / cropPreset.width, fitY / cropPreset.height)
    : Infinity
  const fit = detailed ? Math.min(verticalPhoto ? fitX : fitY, presetFit) : Math.min(fitX, fitY)
  const previewEdge = detailed ? Math.min(8192, Math.round(Math.sqrt(shape * 2_500_000))) : 960
  const crop = useMemo(() => {
    if (cropSelection || !longCrop || !fitX || !fitY) {
      return cropSelection ?? fullCrop
    }
    // A long photo opens with all four corners of the suggested frame visible. The suggestion
    // remains pending until the user moves or resizes it, or explicitly applies the crop.
    const length = Math.min(1, verticalPhoto ? fitY / fitX : fitX / fitY)
    return verticalPhoto
      ? { x: 0.06, y: length * 0.08, width: 0.88, height: length * 0.78 }
      : { x: length * 0.08, y: 0.06, width: length * 0.78, height: 0.88 }
  }, [cropSelection, longCrop, fitX, fitY, verticalPhoto])
  const canApplyCrop = crop.width < 1 || crop.height < 1

  const showCrop = useCallback(
    (selection: Crop) => {
      const x = detailed
        ? (selection.x + selection.width / 2) * photoWidth * fit - box.width / 2
        : 0
      const y = detailed
        ? (selection.y + selection.height / 2) * photoHeight * fit - box.height / 2
        : 0
      stage.current?.scrollTo(x, y)
    },
    [detailed, photoWidth, photoHeight, fit, box.width, box.height]
  )

  useLayoutEffect(() => {
    if (!drag.current) {
      showCrop(crop)
    }
  }, [crop, showCrop])

  useLayoutEffect(() => {
    const element = dialog.current
    const viewport = stage.current
    if (!element || !viewport) {
      return
    }
    element.showModal()
    alive.current = true
    if (isAndroid) {
      void privateDevice.setImagePreviewOpen({ open: true }).catch(() => {})
    }
    const observer = new ResizeObserver(([entry]) => {
      setBox({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(viewport)
    return () => {
      alive.current = false
      observer.disconnect()
      element.close()
      if (isAndroid) {
        void privateDevice.setImagePreviewOpen({ open: false }).catch(() => {})
      }
    }
  }, [])

  const cancelText = useCallback(() => {
    textInput.current?.blur()
    setTextSession(null)
    setMovingLabel(null)
    lastLabelTap.current = null
  }, [])
  const editingText = textSession !== null
  const close = useCallback(() => {
    if (!saving) {
      if (editingText) {
        cancelText()
      } else {
        onClose()
      }
    }
  }, [cancelText, editingText, onClose, saving])
  useEffect(() => {
    window.addEventListener('ds:close-image-preview', close)
    return () => window.removeEventListener('ds:close-image-preview', close)
  }, [close])

  useEffect(() => {
    let disposed = false
    let decoded: ImageBitmap | null = null
    void openPhoto(file, mime)
      .then((image) => {
        decoded = image
        if (disposed) {
          decoded?.close()
        } else if (image) {
          setBitmap(image)
          setEdits([initialPhotoEdit(image.width, image.height)])
        } else {
          setError('photoEditorUnavailable')
        }
      })
      .catch(() => {
        if (!disposed) {
          setError('photoEditorUnavailable')
        }
      })
    return () => {
      disposed = true
      decoded?.close()
    }
  }, [file, mime])

  const markSize = edit
    ? Math.min(edit.width, edit.height) *
      (tool === 'mosaic' ? 0.02 + size * 0.0009 : 0.003 + size * 0.00036)
    : 0
  const pendingEdit = useMemo(
    () => edit && (angle ? rotatePhoto(edit, angle) : tone ? { ...edit, tone } : edit),
    [edit, angle, tone]
  )
  const placeholder = t('photoTextPlaceholder')
  const activeText = useMemo(() => {
    const current = movingLabel ?? textSession
    if (!current || current.label.text.trim()) {
      return current
    }
    return {
      ...current,
      label: { ...current.label, text: placeholder, opacity: 0.85, outline: true },
    }
  }, [movingLabel, textSession, placeholder])
  const preview = useMemo(() => {
    if (!pendingEdit || !activeText || activeText.index === null) {
      return pendingEdit
    }
    return {
      ...pendingEdit,
      marks: pendingEdit.marks.map((item, index) =>
        index === activeText.index ? activeText.label : item
      ),
    }
  }, [pendingEdit, activeText])
  const newLabel = activeText?.index === null ? activeText.label : undefined
  const selectedItem = selectedLabel === null ? undefined : edit?.marks[selectedLabel]
  const redraw = useCallback(
    (pending?: Mark) => {
      if (bitmap && preview && canvas.current) {
        renderer.current ??= makePhotoRenderer()
        renderer.current(canvas.current, bitmap, preview, previewEdge, pending)
      }
    },
    [bitmap, preview, previewEdge]
  )
  useLayoutEffect(() => {
    redraw(newLabel)
    const guide = labelGuide.current
    if (guide && canvas.current && preview) {
      const shown = activeText?.label ?? (selectedItem?.kind === 'text' ? selectedItem : undefined)
      guide.hidden = !shown
      if (shown) {
        const bounds = photoLabelBounds(canvas.current, preview, shown)
        guide.style.left = String(bounds.x * 100) + '%'
        guide.style.top = String(bounds.y * 100) + '%'
        guide.style.width = String(bounds.width * 100) + '%'
        guide.style.height = String(bounds.height * 100) + '%'
      }
    }
  }, [redraw, newLabel, activeText, preview, selectedItem, tool])

  const commit = (next: PhotoEdit) => setEdits((history) => [...history, next])
  const withPending = (acceptSuggested = false) => {
    if (
      tool === 'crop' &&
      edit &&
      canApplyCrop &&
      (cropSelection || (acceptSuggested && longCrop))
    ) {
      return cropPhoto(edit, crop)
    }
    return pendingEdit
  }
  const resetPending = () => {
    setCropSelection(null)
    setCropPreset(null)
    setAspect(0)
    setAngle(0)
    setTone(undefined)
    lastLabelTap.current = null
  }
  const apply = (acceptSuggested = false) => {
    const next = withPending(acceptSuggested)
    if (next && next !== edit) {
      commit(next)
    }
    resetPending()
  }

  const addText = () => {
    if (!edit) {
      return
    }
    setSelectedLabel(null)
    lastLabelTap.current = null
    setTextSession({
      index: null,
      label: {
        kind: 'text',
        text: '',
        sourceFromText: edit.sourceFromPhoto.translate(edit.width / 2, edit.height / 2),
        size: Math.min(edit.width, edit.height) * photoLabelSizeFactor(50),
        sizeSetting: 50,
        color: '#ffffff',
        opacity: 1,
        bold: false,
        italic: false,
        outline: false,
        layout: 'center',
        maxWidth: edit.width * 0.86,
        maxHeight: edit.height * 0.86,
      },
    })
  }

  const editText = (index: number) => {
    const item = edit?.marks[index]
    if (item?.kind === 'text') {
      setSelectedLabel(index)
      setTextSession({ index, label: item })
      lastLabelTap.current = null
    }
  }

  const updateText = (label: PhotoLabel) => {
    setTextSession((current) => current && { ...current, label })
  }

  const confirmText = () => {
    if (!edit || !textSession) {
      return
    }
    const label = movingLabel?.label ?? textSession.label
    if (!label.text.trim()) {
      return
    }
    const index = textSession.index ?? edit.marks.length
    if (label !== edit.marks[index]) {
      const marks = edit.marks.slice()
      marks[index] = label
      commit({ ...edit, marks })
    }
    setSelectedLabel(index)
    cancelText()
  }

  const deleteText = () => {
    if (edit && selectedLabel !== null && selectedItem?.kind === 'text') {
      commit({ ...edit, marks: edit.marks.filter((_, index) => index !== selectedLabel) })
      setSelectedLabel(null)
      lastLabelTap.current = null
    }
  }

  const undo = () => {
    if (withPending() !== edit) {
      resetPending()
    } else {
      setEdits((history) => (history.length > 1 ? history.slice(0, -1) : history))
      setSelectedLabel(null)
    }
  }
  const save = async () => {
    const next = withPending()
    if (!bitmap || !next || saving || editingText) {
      return
    }
    if (next === edits[0]) {
      onClose()
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await exportPhoto(bitmap, next, file, mime)
      if (alive.current) {
        if (onSave(result)) {
          onClose()
        } else {
          setError('photoEditorSaveFailed')
        }
      }
    } catch {
      if (alive.current) {
        setError('photoEditorSaveFailed')
      }
    } finally {
      if (alive.current) {
        setSaving(false)
      }
    }
  }

  const position = (event: PointerEvent): Point => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    }
  }
  const pointDown = (event: PointerEvent<HTMLDivElement>) => {
    if (
      !edit ||
      saving ||
      drag.current ||
      !event.isPrimary ||
      event.button !== 0 ||
      tool === 'rotate' ||
      tool === 'adjust'
    ) {
      return
    }
    const point = position(event)
    const start = { pointer: event.pointerId, start: point }
    if (tool === 'crop') {
      const handle = (event.target as HTMLElement).dataset.handle as CropHandle | undefined
      if (!handle) {
        return
      }
      drag.current = { ...start, kind: 'crop', handle, initial: crop, previous: cropSelection }
    } else if (tool === 'text' && canvas.current) {
      const image = canvas.current
      const paddingX = 9 / Math.max(1, edit.width * fit)
      const paddingY = 9 / Math.max(1, edit.height * fit)
      const hits = (item: PhotoLabel) => {
        const bounds = photoLabelBounds(image, edit, item)
        return (
          point.x >= bounds.x - paddingX &&
          point.x <= bounds.x + bounds.width + paddingX &&
          point.y >= bounds.y - paddingY &&
          point.y <= bounds.y + bounds.height + paddingY
        )
      }
      const index = textSession
        ? textSession.index
        : edit.marks.findLastIndex((item) => item.kind === 'text' && hits(item))
      const hit = textSession ? textSession.label : edit.marks[index ?? -1]
      if (
        !hit ||
        hit.kind !== 'text' ||
        (textSession && (!activeText || !hits(activeText.label)))
      ) {
        if (!textSession) {
          setSelectedLabel(null)
          lastLabelTap.current = null
        }
        return
      }
      // Keep the compatibility mouse event from taking focus back after a tap on the text box.
      event.preventDefault()
      const center = edit.sourceFromPhoto
        .inverse()
        .transformPoint({ x: hit.sourceFromText.e, y: hit.sourceFromText.f })
      if (!textSession) {
        setSelectedLabel(index)
      }
      drag.current = {
        ...start,
        kind: 'label',
        index,
        anchor: { x: center.x / edit.width, y: center.y / edit.height },
        label: hit,
      }
    } else if (tool === 'draw' || tool === 'mosaic') {
      const mark = {
        kind: tool,
        points: [toPhotoPoint(point, edit)],
        color,
        size: markSize * photoSourceScale(edit),
      }
      drag.current = { ...start, kind: 'stroke', mark }
      redraw(mark)
    } else {
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const pointMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current
    if (!edit || active?.pointer !== event.pointerId) {
      return
    }
    const point = position(event)
    if (active.kind === 'stroke') {
      active.mark.points.push(toPhotoPoint(point, edit))
      redraw(active.mark)
      return
    }
    const dx = point.x - active.start.x
    const dy = point.y - active.start.y
    if (active.kind === 'crop') {
      const next =
        dx || dy ? adjustCrop(active.initial, active.handle, dx, dy, edit, aspect) : active.initial
      const initial = active.initial
      const changed =
        next.x !== initial.x ||
        next.y !== initial.y ||
        next.width !== initial.width ||
        next.height !== initial.height
      active.next = changed ? next : undefined
      setCropSelection(changed ? next : active.previous)
      return
    }

    const { width, height } = event.currentTarget.getBoundingClientRect()
    if (!active.moved && Math.hypot(dx * width, dy * height) < 4) {
      return
    }
    active.moved = true
    const nextAnchor = { x: clamp(active.anchor.x + dx), y: clamp(active.anchor.y + dy) }
    const { x, y } = toPhotoPoint(nextAnchor, edit)
    const { a, b, c, d, e, f } = active.label.sourceFromText
    active.next =
      Math.hypot(x - e, y - f) > 0.001
        ? { ...active.label, sourceFromText: new DOMMatrixReadOnly([a, b, c, d, x, y]) }
        : undefined
    setMovingLabel(active.next ? { index: active.index, label: active.next } : null)
  }

  const pointEnd = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current
    if (active?.pointer !== event.pointerId) {
      return
    }
    drag.current = null
    const finished = event.type === 'pointerup'
    if (active.kind === 'crop') {
      if (!finished) {
        setCropSelection(active.previous)
      }
      showCrop(finished ? (active.next ?? active.initial) : active.initial)
    } else if (active.kind === 'stroke') {
      if (finished && edit) {
        commit({ ...edit, marks: [...edit.marks, active.mark] })
      }
      redraw()
    } else {
      const next = active.next
      if (finished && next) {
        if (textSession) {
          updateText(next)
        } else if (edit) {
          commit({
            ...edit,
            marks: edit.marks.map((item, index) => (index === active.index ? next : item)),
          })
        }
      } else if (finished && !active.moved) {
        if (textSession) {
          textInput.current?.focus({ preventScroll: true })
        } else if (active.index !== null) {
          const previous = lastLabelTap.current
          if (
            previous?.index === active.index &&
            event.timeStamp - previous.time <= 380 &&
            Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 30
          ) {
            editText(active.index)
          } else {
            lastLabelTap.current = {
              index: active.index,
              x: event.clientX,
              y: event.clientY,
              time: event.timeStamp,
            }
          }
        }
      }
      if (active.moved || !finished) {
        lastLabelTap.current = null
      }
      setMovingLabel(null)
    }
  }

  const commitTransform = (transform: (current: PhotoEdit) => PhotoEdit) => {
    if (pendingEdit) {
      commit(transform(pendingEdit))
      resetPending()
    }
  }

  const selectAspect = (nextAspect: number) => {
    if (nextAspect === aspect || drag.current) {
      return
    }
    setAspect(nextAspect)
    if (!nextAspect) {
      setCropSelection(fullCrop)
      setCropPreset(fullCrop)
      return
    }

    const ratio = nextAspect / (photoWidth / photoHeight)
    const width = Math.min(1, ratio)
    const height = Math.min(1, 1 / ratio)
    const next =
      width === 1 && height === 1
        ? null
        : {
            x: clamp(crop.x + (crop.width - width) / 2, 0, 1 - width),
            y: clamp(crop.y + (crop.height - height) / 2, 0, 1 - height),
            width,
            height,
          }
    setCropSelection(next)
    setCropPreset(next)
  }

  const positionLimit = Math.max(0, 1 - (verticalPhoto ? crop.height : crop.width))
  const positionPercent = positionLimit
    ? Math.round(((verticalPhoto ? crop.y : crop.x) / positionLimit) * 100)
    : 0
  const shiftCrop = (position: number) => {
    const offset = (positionLimit * position) / 100
    setCropSelection(verticalPhoto ? { ...crop, y: offset } : { ...crop, x: offset })
  }
  const cropBounds = {
    left: `${crop.x * 100}%`,
    top: `${crop.y * 100}%`,
    width: `${crop.width * 100}%`,
    height: `${crop.height * 100}%`,
  }
  return createPortal(
    <dialog
      ref={dialog}
      className={styles.editor}
      data-ds-image-preview
      aria-label={t('photoEdit')}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header className={styles.header}>
        <button
          type="button"
          className={styles.back}
          aria-label={t('cancel')}
          onClick={close}
          disabled={saving}
        >
          <IconChevronRightOutline14 />
        </button>
        <div className={styles.heading}>
          <strong>{t('photoEdit')}</strong>
          <span title={file.name}>{file.name}</span>
        </div>
        <button
          type="button"
          className={styles.undo}
          aria-label={t('photoUndo')}
          onClick={undo}
          disabled={saving || editingText || (edits.length < 2 && withPending() === edit)}
        >
          <IconRefreshOutline16 />
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!edit || saving || editingText}
          className={styles.primary}
          data-ds-button="primary"
        >
          {t('photoDone')}
        </button>
      </header>
      <div
        ref={stage}
        className={styles.stage}
        data-detail={detailed || undefined}
        aria-busy={(!edit && !error) || saving}
      >
        {!edit ? (
          <span role="status">{t(error ?? 'photoEditorLoading')}</span>
        ) : (
          <div
            className={styles.surface}
            style={{ width: photoWidth * fit, height: photoHeight * fit }}
            onPointerDown={pointDown}
            onPointerMove={pointMove}
            onPointerUp={pointEnd}
            onPointerCancel={pointEnd}
            onLostPointerCapture={pointEnd}
          >
            <canvas ref={canvas} aria-label={file.name} />
            {tool === 'crop' ? (
              <>
                <div className={styles.cropShade} aria-hidden="true">
                  <span style={cropBounds} />
                </div>
                <div
                  className={styles.crop}
                  data-handle="move"
                  data-narrow={crop.width * photoWidth * fit < 70 || undefined}
                  data-short={crop.height * photoHeight * fit < 70 || undefined}
                  style={cropBounds}
                >
                  {cropHandles.map((handle) => (
                    <i key={handle} data-handle={handle} />
                  ))}
                </div>
              </>
            ) : null}
            {tool === 'text' ? (
              <div ref={labelGuide} className={styles.labelGuide} aria-hidden="true" hidden />
            ) : null}
          </div>
        )}
      </div>
      {textSession ? (
        <PhotoTextPanel
          label={textSession.label}
          input={textInput}
          onChange={updateText}
          onCancel={cancelText}
          onConfirm={confirmText}
        />
      ) : edit ? (
        <footer className={styles.controls}>
          {error ? <div role="alert">{t(error)}</div> : null}
          <div className={styles.options} aria-label={t(labels[tool])}>
            {tool === 'crop' ? (
              <>
                <span className={styles.cropHint}>{t('photoCropGuidance')}</span>
                <div className={styles.cropActions}>
                  <div className={styles.ratios} role="group" aria-label={t('photoCropRatio')}>
                    {ratios.map(([ratio, title]) => (
                      <button
                        type="button"
                        key={ratio}
                        aria-pressed={ratio === aspect}
                        onClick={() => selectAspect(ratio)}
                        disabled={saving}
                      >
                        {title || t('photoFree')}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={styles.apply}
                    onClick={() => apply(true)}
                    disabled={!canApplyCrop || saving}
                  >
                    {t('photoApply')}
                  </button>
                </div>
                {longCrop ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      if (cropPreset === fullCrop) {
                        setCropPreset(null)
                      }
                      setShowWholePhoto(detailed)
                    }}
                  >
                    {t(detailed ? 'photoCropOverview' : 'photoCropDetail')}
                  </button>
                ) : null}
                {longCrop ? (
                  <PhotoRange
                    label={t('photoCropPosition')}
                    min={0}
                    max={100}
                    value={positionPercent}
                    readout={`${positionPercent}%`}
                    onChange={shiftCrop}
                    disabled={saving || !positionLimit}
                  />
                ) : null}
              </>
            ) : null}
            {tool === 'rotate' ? (
              <div className={styles.transform}>
                <PhotoRange
                  label={t('photoStraighten')}
                  min={-45}
                  max={45}
                  value={angle}
                  readout={`${angle}°`}
                  disabled={saving}
                  onChange={setAngle}
                />
                <div className={styles.rotateActions}>
                  <button
                    type="button"
                    onClick={() => commitTransform((current) => rotatePhoto(current, -90, true))}
                    disabled={saving}
                  >
                    {t('photoRotateLeft')}
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTransform((current) => rotatePhoto(current, 90, true))}
                    disabled={saving}
                  >
                    {t('photoRotateRight')}
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTransform((current) => flipPhoto(current, true))}
                    disabled={saving}
                  >
                    {t('photoFlipHorizontal')}
                  </button>
                  <button
                    type="button"
                    onClick={() => commitTransform((current) => flipPhoto(current, false))}
                    disabled={saving}
                  >
                    {t('photoFlipVertical')}
                  </button>
                </div>
              </div>
            ) : null}
            {tool === 'adjust' ? (
              <div className={styles.transform}>
                <PhotoRange
                  label={t(toneLabels[toneControl])}
                  min={50}
                  max={160}
                  value={(tone ?? edit.tone)[toneControl]}
                  readout={(tone ?? edit.tone)[toneControl] - 100}
                  disabled={saving}
                  onChange={(value) =>
                    setTone((current) => ({ ...(current ?? edit.tone), [toneControl]: value }))
                  }
                />
                <div className={styles.segments}>
                  {(Object.keys(toneLabels) as (keyof PhotoEdit['tone'])[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={toneControl === key}
                      onClick={() => setToneControl(key)}
                      disabled={saving}
                    >
                      {t(toneLabels[key])}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={styles.apply}
                    onClick={() => apply()}
                    disabled={!tone || saving}
                  >
                    {t('photoApply')}
                  </button>
                </div>
              </div>
            ) : null}
            {tool === 'text' ? (
              <div className={styles.textActions}>
                <button
                  type="button"
                  className={styles.addText}
                  aria-label={t('photoTextAdd')}
                  disabled={saving}
                  onClick={addText}
                >
                  <span aria-hidden="true">＋</span>
                  {t('photoTextAdd')}
                </button>
                {selectedLabel !== null && selectedItem?.kind === 'text' ? (
                  <>
                    <button type="button" disabled={saving} onClick={() => editText(selectedLabel)}>
                      {t('photoTextEdit')}
                    </button>
                    <button type="button" disabled={saving} onClick={deleteText}>
                      {t('photoTextDelete')}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
          {tool === 'draw' || tool === 'mosaic' ? (
            <div className={styles.brush}>
              {tool !== 'mosaic' ? (
                <div className={styles.palette} role="group" aria-label={t('photoColor')}>
                  {colors.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={`${t('photoColor')} ${value}`}
                      aria-pressed={color === value}
                      disabled={saving}
                      onClick={() => setColor(value)}
                    >
                      <span style={{ background: value }} />
                    </button>
                  ))}
                  <input
                    type="color"
                    value={color}
                    aria-label={t('photoColor')}
                    onChange={(event) => setColor(event.target.value)}
                    disabled={saving}
                  />
                </div>
              ) : null}
              <PhotoRange
                label={t('photoSize')}
                min={0}
                max={100}
                value={size}
                onChange={setSize}
                disabled={saving}
              />
            </div>
          ) : null}
          <div className={styles.toolbar} role="group" aria-label={t('photoEdit')}>
            {tools.map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={value === tool}
                disabled={saving}
                onClick={() => {
                  if (value !== tool) {
                    apply()
                    setTool(value)
                  }
                }}
              >
                <span className={styles.toolIcon} aria-hidden="true">
                  {toolIcons[value]}
                </span>
                <span>{t(labels[value])}</span>
              </button>
            ))}
          </div>
        </footer>
      ) : null}
    </dialog>,
    document.body
  )
}
