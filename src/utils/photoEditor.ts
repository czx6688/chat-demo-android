import { MAX_IMAGE_EDGE } from './resizeUploadImage.js'

export type Point = { x: number; y: number }
export type Crop = Point & { width: number; height: number }
type Stroke = { kind: 'draw' | 'mosaic'; points: Point[]; size: number; color: string }
export type PhotoTextLayout = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'
export type PhotoLabel = {
  kind: 'text'
  sourceFromText: DOMMatrixReadOnly
  size: number
  sizeSetting: number
  color: string
  text: string
  opacity: number
  bold: boolean
  italic: boolean
  outline: boolean
  layout: PhotoTextLayout
  maxWidth: number
  maxHeight: number
}
export type Mark = Stroke | PhotoLabel
const defaultPhotoTone = { brightness: 100, contrast: 100, saturation: 100 }
export type PhotoEdit = {
  width: number
  height: number
  // Map the visible photo back into the decoded source, so crop, rotation, and marks share coordinates.
  sourceFromPhoto: DOMMatrixReadOnly
  tone: typeof defaultPhotoTone
  marks: Mark[]
}

const editableTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
export const canEditPhoto = (mime: string) => editableTypes.has(mime)

const canvasContext = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas 2D is unavailable')
  }
  return ctx
}

// An animated file can still be attached as-is. Editing it on canvas would discard its frames.
const openStillPhoto = async (file: Blob, mime: string) => {
  if (mime === 'image/png') {
    // A bounded scan also avoids thousands of tiny reads on a malformed file.
    let offset = 8
    let hasImageData = false
    for (let count = 0; count < 256; count += 1) {
      if (offset + 8 > file.size) {
        throw new Error('Incomplete PNG')
      }
      const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
      const type = header.getUint32(4)
      if (type === 0x6163544c) {
        return null // acTL
      }
      if (type === 0x49444154) {
        hasImageData = true
        break // IDAT
      }
      offset += header.getUint32(0) + 12
    }
    if (!hasImageData) {
      throw new Error('Missing PNG image data')
    }
  } else if (mime === 'image/webp') {
    const header = new Uint8Array(await file.slice(12, 21).arrayBuffer())
    if (String.fromCharCode(...header.subarray(0, 4)) === 'VP8X' && header[8] & 0x02) {
      return null
    }
  }
  return createImageBitmap(file, { imageOrientation: 'from-image' })
}

export const openPhoto = async (file: File, mime: string) => {
  try {
    return await openStillPhoto(file, mime)
  } catch {
    // Some Android pickers expose a provider-backed File. Retry from local bytes if it cannot be decoded directly.
    return openStillPhoto(new Blob([await file.arrayBuffer()], { type: mime }), mime)
  }
}

export const initialPhotoEdit = (width: number, height: number): PhotoEdit => ({
  width,
  height,
  sourceFromPhoto: new DOMMatrixReadOnly(),
  tone: defaultPhotoTone,
  marks: [],
})

export const toPhotoPoint = ({ x, y }: Point, edit: PhotoEdit): Point =>
  edit.sourceFromPhoto.transformPoint({ x: x * edit.width, y: y * edit.height })

export const photoSourceScale = ({ sourceFromPhoto }: PhotoEdit) =>
  Math.hypot(sourceFromPhoto.a, sourceFromPhoto.b)

const setLabelFont = (ctx: CanvasRenderingContext2D, label: PhotoLabel) => {
  ctx.font = `${label.italic ? 'italic ' : ''}${label.bold ? '700' : '400'} ${label.size}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
}

export const photoLabelSizeFactor = (size: number) => 0.035 + size * 0.0011

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const splitGlyphs = (line: string) => Array.from(graphemes.segment(line), ({ segment }) => segment)

// Preview, touch bounds and export all use the same local text layout.
const layoutLabel = (ctx: CanvasRenderingContext2D, label: PhotoLabel) => {
  setLabelFont(ctx, label)
  const rowHeight = label.size * 1.25
  const lines = label.text.split(/\r\n?|\n/)
  const { layout } = label
  if (layout === 'top' || layout === 'middle' || layout === 'bottom') {
    const maxRows = Math.max(1, Math.floor(label.maxHeight / rowHeight))
    const columns = lines.flatMap((line) => {
      const glyphs = splitGlyphs(line)
      if (!glyphs.length) {
        return [[]]
      }
      const chunks: string[][] = []
      for (let start = 0; start < glyphs.length; start += maxRows) {
        chunks.push(glyphs.slice(start, start + maxRows))
      }
      return chunks
    })
    const rows = Math.max(1, ...columns.map((column) => column.length))
    const columnWidth = Math.max(
      rowHeight,
      ...columns.flat().map((glyph) => ctx.measureText(glyph).width)
    )
    const width = columns.length * columnWidth
    const height = rows * rowHeight
    const runs = columns.flatMap((column, index) => {
      const space = rows - column.length
      const inset = layout === 'bottom' ? space : layout === 'middle' ? space / 2 : 0
      return column.map((text, row) => ({
        text,
        x: width / 2 - (index + 0.5) * columnWidth,
        y: (inset + row + 0.5) * rowHeight - height / 2,
      }))
    })
    return { width, height, runs }
  }

  const rows = lines.flatMap((line) => {
    const wrapped: string[] = []
    let row = ''
    for (const glyph of splitGlyphs(line)) {
      if (row && ctx.measureText(row + glyph).width > label.maxWidth) {
        wrapped.push(row)
        row = glyph
      } else {
        row += glyph
      }
    }
    wrapped.push(row)
    return wrapped
  })
  const widths = rows.map((row) => ctx.measureText(row).width)
  const width = Math.max(label.size, ...widths)
  const height = rows.length * rowHeight
  const runs = rows.map((text, index) => {
    const space = (width - widths[index]) / 2
    return {
      text,
      x: layout === 'left' ? -space : layout === 'right' ? space : 0,
      y: (index + 0.5) * rowHeight - height / 2,
    }
  })
  return { width, height, runs }
}

export const photoLabelBounds = (
  canvas: HTMLCanvasElement,
  edit: PhotoEdit,
  label: PhotoLabel
): Crop => {
  const ctx = canvasContext(canvas)
  ctx.save()
  const { width, height } = layoutLabel(ctx, label)
  ctx.restore()
  const right = width / 2
  const bottom = height / 2
  const toPhoto = edit.sourceFromPhoto.inverse().multiply(label.sourceFromText)
  const points = [
    { x: -right, y: -bottom },
    { x: right, y: -bottom },
    { x: -right, y: bottom },
    { x: right, y: bottom },
  ].map((point) => toPhoto.transformPoint(point))
  const x = Math.min(...points.map((point) => point.x))
  const y = Math.min(...points.map((point) => point.y))
  return {
    x: x / edit.width,
    y: y / edit.height,
    width: (Math.max(...points.map((point) => point.x)) - x) / edit.width,
    height: (Math.max(...points.map((point) => point.y)) - y) / edit.height,
  }
}

export const cropPhoto = (edit: PhotoEdit, crop: Crop): PhotoEdit => ({
  ...edit,
  width: crop.width * edit.width,
  height: crop.height * edit.height,
  sourceFromPhoto: edit.sourceFromPhoto.translate(crop.x * edit.width, crop.y * edit.height),
})

export const rotatePhoto = (edit: PhotoEdit, degrees: number, quarterTurn = false): PhotoEdit => {
  const width = quarterTurn ? edit.height : edit.width
  const height = quarterTurn ? edit.width : edit.height
  const radians = (degrees * Math.PI) / 180
  const sin = Math.abs(Math.sin(radians))
  const cos = Math.abs(Math.cos(radians))
  // Straightening keeps the new frame inside the previous one, so no blank corners are exported.
  const scale = quarterTurn ? 1 : 1 / (cos + sin * Math.max(width / height, height / width))
  return {
    ...edit,
    width,
    height,
    sourceFromPhoto: edit.sourceFromPhoto
      .translate(edit.width / 2, edit.height / 2)
      .rotate(-degrees)
      .scale(scale)
      .translate(-width / 2, -height / 2),
  }
}

export const flipPhoto = (edit: PhotoEdit, horizontal: boolean): PhotoEdit => ({
  ...edit,
  sourceFromPhoto: edit.sourceFromPhoto
    .translate(horizontal ? edit.width : 0, horizontal ? 0 : edit.height)
    .scale(horizontal ? -1 : 1, horizontal ? 1 : -1),
})

const drawStroke = (
  ctx: CanvasRenderingContext2D,
  points: Point[],
  size: number,
  color: string
) => {
  const first = points[0]
  ctx.beginPath()
  if (points.length === 1) {
    ctx.arc(first.x, first.y, size / 2, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
    return
  }
  ctx.moveTo(first.x, first.y)
  for (const point of points.slice(1)) {
    ctx.lineTo(point.x, point.y)
  }
  ctx.lineWidth = size
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = color
  ctx.stroke()
}

// Keep pixel sampling independent of the stroke mask so small mosaic brushes still cover exactly where drawn.
const drawMosaic = (
  ctx: CanvasRenderingContext2D,
  points: Point[],
  size: number,
  tiles: HTMLCanvasElement,
  layer: HTMLCanvasElement
) => {
  const { width, height } = ctx.canvas
  const block = Math.max(5, size / 3)
  tiles.width = Math.max(1, Math.round(width / block))
  tiles.height = Math.max(1, Math.round(height / block))
  const sampled = canvasContext(tiles)
  sampled.imageSmoothingQuality = 'high'
  sampled.drawImage(ctx.canvas, 0, 0, tiles.width, tiles.height)
  if (layer.width !== width || layer.height !== height) {
    layer.width = width
    layer.height = height
  }
  const mask = canvasContext(layer)
  mask.clearRect(0, 0, width, height)
  drawStroke(mask, points, size, '#000')
  mask.globalCompositeOperation = 'source-in'
  mask.imageSmoothingEnabled = false
  mask.drawImage(tiles, 0, 0, width, height)
  mask.globalCompositeOperation = 'source-over'
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  drawStroke(ctx, points, size, '#000')
  ctx.restore()
  ctx.drawImage(layer, 0, 0)
}

export const makePhotoRenderer = () => {
  const tiles = document.createElement('canvas')
  const layer = document.createElement('canvas')
  return (
    canvas: HTMLCanvasElement,
    bitmap: ImageBitmap,
    edit: PhotoEdit,
    maxEdge: number,
    pending?: Mark
  ) => {
    const { sourceFromPhoto, marks, tone } = edit
    const scale = Math.min(1, maxEdge / Math.max(edit.width, edit.height))
    const width = Math.max(1, Math.round(edit.width * scale))
    const height = Math.max(1, Math.round(edit.height * scale))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvasContext(canvas)
    ctx.clearRect(0, 0, width, height)
    ctx.save()
    const canvasFromSource = new DOMMatrix()
      .scale(width / edit.width, height / edit.height)
      .multiply(sourceFromPhoto.inverse())
    ctx.setTransform(canvasFromSource)
    if (tone !== defaultPhotoTone) {
      ctx.filter = `brightness(${tone.brightness}%) contrast(${tone.contrast}%) saturate(${tone.saturation}%)`
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0)
    ctx.restore()

    const toCanvasPoint = (point: Point) => canvasFromSource.transformPoint(point)
    for (const mark of pending ? [...marks, pending] : marks) {
      const markSize = Math.max(1, (mark.size * scale) / photoSourceScale(edit))
      if (mark.kind === 'text') {
        ctx.save()
        ctx.setTransform(canvasFromSource.multiply(mark.sourceFromText))
        ctx.globalAlpha = mark.opacity
        const { runs } = layoutLabel(ctx, mark)
        ctx.lineJoin = 'round'
        ctx.lineWidth = Math.max(1, mark.size * 0.13)
        const rgb = Number.parseInt(mark.color.slice(1), 16)
        const brightness =
          0.299 * ((rgb >> 16) & 255) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255)
        ctx.strokeStyle = brightness < 138 ? '#fff' : '#111'
        ctx.fillStyle = mark.color
        for (const { text, x, y } of runs) {
          if (mark.outline) {
            ctx.strokeText(text, x, y)
          }
          ctx.fillText(text, x, y)
        }
        ctx.restore()
      } else if (mark.kind === 'mosaic') {
        drawMosaic(ctx, mark.points.map(toCanvasPoint), markSize, tiles, layer)
      } else {
        drawStroke(ctx, mark.points.map(toCanvasPoint), markSize, mark.color)
      }
    }
  }
}

export const exportPhoto = async (
  bitmap: ImageBitmap,
  edit: PhotoEdit,
  original: File,
  mime: string
) => {
  const canvas = document.createElement('canvas')
  makePhotoRenderer()(canvas, bitmap, edit, MAX_IMAGE_EDGE)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.9))
  if (!blob) {
    throw new Error('Photo encoding failed')
  }
  const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png'
  const name =
    blob.type === mime ? original.name : `${original.name.replace(/\.[^.]+$/, '')}.${extension}`
  return new File([blob], name, { type: blob.type })
}
