// 上传图片的长边上限，单位为像素；选图入草稿与补传旧图前都按该上限压缩。
export const MAX_IMAGE_EDGE = 2048
// JPEG 与 WebP 的编码质量；其余位图输出 PNG，toBlob 会忽略质量参数。
const IMAGE_QUALITY = 0.85

/**
 * 不能安全重编码的图片：动图重编码只会保留一帧，SVG 是矢量图，HEIC/HEIF 浏览器通常无法解码。
 * 这些文件原样上传，避免为了尺寸丢失动画或格式信息。
 */
const PASSTHROUGH_IMAGE_TYPES = new Set(['image/gif', 'image/svg+xml', 'image/heic', 'image/heif'])

const isPassthroughImage = (file: File) => PASSTHROUGH_IMAGE_TYPES.has(file.type)

const readUploadImage = async (blob: Blob, dimensionsOnly = false) => {
  const image = new Image()
  const url = URL.createObjectURL(blob)
  try {
    // 补传原尺寸图片只需知道长宽，不要求浏览器先把所有像素解码到内存。
    image.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Cannot load image'))
      image.src = url
    })
    if (!dimensionsOnly) {
      await image.decode()
    }
    return { image, longestEdge: Math.max(image.naturalWidth, image.naturalHeight) }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 复用旧 file_id 前，用本地原件检查当时上传的图片是否超限。 */
export const isUploadImageOversized = async (blob: Blob): Promise<boolean> =>
  (await readUploadImage(blob, true)).longestEdge > MAX_IMAGE_EDGE

/** 按长边上限缩放并重编码：JPEG/WebP 沿用原格式，其余位图输出 PNG。 */
const encodeUploadImage = async (
  image: HTMLImageElement,
  file: File,
  signal?: AbortSignal
): Promise<File> => {
  const longestEdge = Math.max(image.naturalWidth, image.naturalHeight)
  // 宽和高都乘以「长边上限 ÷ 原图长边」，这样横图和竖图都能按原比例缩到同一上限；小图不放大。
  const scale = Math.min(1, MAX_IMAGE_EDGE / longestEdge)
  const canvas = document.createElement('canvas')
  // 画布宽高需要整数像素。极细长图的短边可能舍入为 0，因此至少保留 1 像素。
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Cannot resize image')
    }
    // drawImage 将整张图重采样到目标尺寸的画布上。
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const type = file.type === 'image/jpeg' || file.type === 'image/webp' ? file.type : 'image/png'
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('Cannot encode image'))),
        type,
        IMAGE_QUALITY
      )
    })
    signal?.throwIfAborted()
    // 浏览器可能回退到 PNG，上传文件的后缀以实际编码为准。
    const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type.slice('image/'.length)
    const name = file.name.replace(/\.[^.]*$/, '') + '.' + extension
    return new File([blob], name, { type: blob.type, lastModified: file.lastModified })
  } finally {
    canvas.width = canvas.height = 0
  }
}

// 网络请求可以并行，完整解码和画布缩放最多同时两张，限制手机内存峰值。
let resizing = 0
const waiting: (() => void)[] = []

/** 图片在尺寸上限内时返回原文件，超限时生成按比例缩小的上传副本。 */
export const resizeUploadImage = async (file: File, signal?: AbortSignal): Promise<File> => {
  signal?.throwIfAborted()
  // 动图、矢量图等无法安全重编码的图片保持原样；解码失败交给调用方按上传失败处理。
  if (isPassthroughImage(file)) {
    return file
  }
  const { image, longestEdge } = await readUploadImage(file, true)
  signal?.throwIfAborted()
  if (longestEdge <= MAX_IMAGE_EDGE) {
    return file
  }
  if (resizing >= 2) {
    await new Promise<void>((resolve) => waiting.push(resolve))
  } else {
    resizing++
  }
  try {
    signal?.throwIfAborted()
    await image.decode()
    signal?.throwIfAborted()
    return await encodeUploadImage(image, file, signal)
  } finally {
    const next = waiting.shift()
    if (next) {
      next()
    } else {
      resizing--
    }
  }
}

/** 压缩失败而回退原图的文件，供界面只提示一次「已使用原图上传」。 */
const fallbackFiles = new WeakSet<File>()

/** 该文件是否在草稿压缩阶段实际回退成了原图 */
export const isDraftImageFallback = (file: File) => fallbackFiles.has(file)

/**
 * 选图入草稿前压缩：位图按长边 1024 重编码，压缩后反而更大时保留原图。
 * 非图片、动图、SVG、HEIC/HEIF、解码失败时原样返回，不阻断整批附件。
 */
export const compressDraftImage = async (file: File, signal?: AbortSignal): Promise<File> => {
  if (!file.type.startsWith('image/') || isPassthroughImage(file)) {
    return file
  }
  signal?.throwIfAborted()
  try {
    const { image } = await readUploadImage(file)
    signal?.throwIfAborted()
    const compressed = await encodeUploadImage(image, file, signal)
    // 压缩后反而更大时用原文件，避免画质下降的同时还增加上传体积。
    return compressed.size < file.size ? compressed : file
  } catch {
    signal?.throwIfAborted()
    // 解码或编码失败（损坏文件、浏览器缺少解码器）时回退原图，记下来供界面提示。
    fallbackFiles.add(file)
    return file
  }
}
