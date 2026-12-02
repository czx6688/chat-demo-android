import { resolveMimeType } from '../../services/attachments.js'
import { MAX_IMAGE_EDGE } from '../../utils/resizeUploadImage.js'

export type Point = { x: number; y: number }
export type PhotoSize = { width: number; height: number }
export type Crop = Point & PhotoSize
export type Stroke = { kind: 'draw' | 'mosaic'; points: Point[]; width: number; color: string }
export type PhotoEdit =
  | Stroke
  | { kind: 'crop'; crop: Crop }
  | { kind: 'rotate'; direction: -1 | 1 }
  | { kind: 'text'; at: Point; value: string; size: number; color: string }

const editableTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
export const canEditPhoto = (file: File) =>
  editableTypes.has(resolveMimeType(file)) && !/\.apng$/i.test(file.name)

export const photoContext = (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Canvas is unavailable')
  }
  return context
}

export const photoSize = (width: number, height: number, edge = MAX_IMAGE_EDGE): PhotoSize => {
  const scale = Math.min(1, edge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export const limitPoint = (point: Point, size: PhotoSize): Point => ({
  x: Math.max(0, Math.min(size.width, point.x)),
  y: Math.max(0, Math.min(size.height, point.y)),
})

export const photoCrop = (start: Point, end: Point, size: PhotoSize): Crop => {
  const a = limitPoint(start, size)
  const b = limitPoint(end, size)
  const x = Math.min(size.width - 1, Math.round(Math.min(a.x, b.x)))
  const y = Math.min(size.height - 1, Math.round(Math.min(a.y, b.y)))
  return {
    x,
    y,
    width: Math.max(1, Math.round(Math.max(a.x, b.x)) - x),
    height: Math.max(1, Math.round(Math.max(a.y, b.y)) - y),
  }
}

const isAnimatedRaster = async (file: File) => {
  const view = new DataView(await file.slice(0, 33).arrayBuffer())
  if (
    view.byteLength >= 21 &&
    view.getUint32(0) === 0x52494646 &&
    view.getUint32(8) === 0x57454250 &&
    view.getUint32(12) === 0x56503858
  ) {
    return (view.getUint8(20) & 2) !== 0 // WebP VP8X animation flag
  }
  if (view.byteLength < 33 || view.getUint32(0) !== 0x89504e47) {
    return false
  }
  // APNG's animation control chunk precedes the first image data chunk.
  let offset = 8
  for (let chunks = 0; offset + 8 <= file.size && chunks < 256; chunks++) {
    const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
    const kind = chunk.getUint32(4)
    if (kind === 0x6163544c) {
      return true
    }
    if (kind === 0x49444154 || kind === 0x49454e44) {
      return false
    }
    offset += chunk.getUint32(0) + 12
  }
  throw new Error('Invalid PNG chunk sequence')
}

export const loadPhoto = async (file: File) => {
  if (await isAnimatedRaster(file)) {
    throw new Error('Animated image')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) {
      throw new Error('Invalid image dimensions')
    }
    const base = document.createElement('canvas')
    const size = photoSize(image.naturalWidth, image.naturalHeight)
    base.width = size.width
    base.height = size.height
    photoContext(base).drawImage(image, 0, 0, size.width, size.height)
    return base
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const pixelatePhoto = (photo: HTMLCanvasElement, brushWidth: number) => {
  const block = Math.max(3, Math.round(brushWidth / 3))
  const small = document.createElement('canvas')
  small.width = Math.max(1, Math.ceil(photo.width / block))
  small.height = Math.max(1, Math.ceil(photo.height / block))
  const sample = photoContext(small)
  sample.fillStyle = '#fff'
  sample.fillRect(0, 0, small.width, small.height)
  sample.drawImage(photo, 0, 0, small.width, small.height)
  const pixels = document.createElement('canvas')
  pixels.width = photo.width
  pixels.height = photo.height
  const context = photoContext(pixels)
  context.imageSmoothingEnabled = false
  context.drawImage(small, 0, 0, pixels.width, pixels.height)
  return pixels
}

export const paintStroke = (
  canvas: HTMLCanvasElement,
  stroke: Stroke,
  pixels?: HTMLCanvasElement
) => {
  const context = photoContext(canvas)
  const [first, ...rest] = stroke.points
  if (!first) {
    return
  }
  const paint = pixels ? context.createPattern(pixels, 'no-repeat') : stroke.color
  if (!paint) {
    return
  }
  context.beginPath()
  if (rest.length === 0) {
    context.arc(first.x, first.y, stroke.width / 2, 0, 2 * Math.PI)
    context.fillStyle = paint
    context.fill()
    return
  }
  context.moveTo(first.x, first.y)
  for (const point of rest) {
    context.lineTo(point.x, point.y)
  }
  context.strokeStyle = paint
  context.lineWidth = stroke.width
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.stroke()
}

export const paintPhoto = (
  canvas: HTMLCanvasElement,
  base: HTMLCanvasElement,
  edits: PhotoEdit[]
) => {
  canvas.width = base.width
  canvas.height = base.height
  const context = photoContext(canvas)
  context.drawImage(base, 0, 0)
  const scratch = document.createElement('canvas')
  for (const edit of edits) {
    if (edit.kind === 'draw' || edit.kind === 'mosaic') {
      paintStroke(
        canvas,
        edit,
        edit.kind === 'mosaic' ? pixelatePhoto(canvas, edit.width) : undefined
      )
    } else if (edit.kind === 'text') {
      const x = Math.min(edit.at.x, Math.max(0, canvas.width - edit.size * 2))
      const y = Math.min(edit.at.y, Math.max(0, canvas.height - edit.size * 1.25))
      const maxWidth = canvas.width - x
      context.font = `600 ${edit.size}px system-ui, sans-serif`
      context.textBaseline = 'top'
      context.lineJoin = 'round'
      context.lineWidth = Math.max(1, edit.size / 12)
      context.strokeStyle = '#141414'
      context.fillStyle = edit.color
      context.strokeText(edit.value, x, y, maxWidth)
      context.fillText(edit.value, x, y, maxWidth)
    } else if (edit.kind === 'crop' || edit.kind === 'rotate') {
      scratch.width = canvas.width
      scratch.height = canvas.height
      photoContext(scratch).drawImage(canvas, 0, 0)
      if (edit.kind === 'crop') {
        const { x, y, width, height } = edit.crop
        canvas.width = width
        canvas.height = height
        context.drawImage(scratch, -x, -y)
      } else {
        canvas.width = scratch.height
        canvas.height = scratch.width
        context.save()
        context.translate(canvas.width / 2, canvas.height / 2)
        context.rotate((edit.direction * Math.PI) / 2)
        context.drawImage(scratch, -scratch.width / 2, -scratch.height / 2)
        context.restore()
      }
    }
  }
}

export const savePhoto = async (canvas: HTMLCanvasElement, file: File) => {
  const type = resolveMimeType(file)
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) {
          resolve(result)
        } else {
          reject(new Error('Cannot encode photo'))
        }
      },
      type,
      0.92
    )
  })
  const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type.slice('image/'.length)
  const name = file.name.replace(/\.[^.]+$/, '')
  return new File([blob], `${name}.${extension}`, { type: blob.type })
}
