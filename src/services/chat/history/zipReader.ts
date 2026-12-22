import { Inflate } from 'fflate'
import { isAndroid } from '../../privateDevice.js'

const READ_CHUNK_BYTES = 1024 * 1024
const READ_AHEAD_BYTES = 4 * 1024 * 1024
// 控制每轮同步解压的工作量；输出交给调用方保存后才继续读取。
const INFLATE_CHUNK_BYTES = 8 * 1024

/** ZIP 结构损坏或使用了不支持的特性 */
export class ArchiveError extends Error {
  constructor() {
    super('Invalid or unsupported history archive')
    this.name = 'ArchiveError'
  }
}

const invalid = (): never => {
  throw new ArchiveError()
}

/** 本地文件头签名 PK\x03\x04，用于在解析前区分 ZIP 与其他文件。 */
export const isZipFile = async (file: File) => {
  const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  return bytes.length === 4 && bytes.every((byte, index) => byte === [0x50, 0x4b, 3, 4][index])
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return crc >>> 0
})

// ZIP CRC-32 slicing-by-8，导入与导出复用。
const nextTable = (table: Uint32Array) =>
  table.map((value) => (value >>> 8) ^ crcTable[value & 0xff])
const crc1 = nextTable(crcTable)
const crc2 = nextTable(crc1)
const crc3 = nextTable(crc2)
const crc4 = nextTable(crc3)
const crc5 = nextTable(crc4)
const crc6 = nextTable(crc5)
const crc7 = nextTable(crc6)

export const updateCrc = (crc: number, bytes: Uint8Array) => {
  const view = viewOf(bytes)
  let offset = 0
  for (; offset + 8 <= bytes.length; offset += 8) {
    const first = crc ^ view.getUint32(offset, true)
    const word = view.getUint32(offset + 4, true)
    crc =
      crc7[first & 0xff] ^
      crc6[(first >>> 8) & 0xff] ^
      crc5[(first >>> 16) & 0xff] ^
      crc4[first >>> 24] ^
      crc3[word & 0xff] ^
      crc2[(word >>> 8) & 0xff] ^
      crc1[(word >>> 16) & 0xff] ^
      crcTable[word >>> 24]
  }
  for (; offset < bytes.length; offset++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[offset]) & 0xff]
  }
  return crc
}

const readBytes = async (file: File, start: number, length: number) => {
  if (start < 0 || length < 0 || start + length > file.size) {
    invalid()
  }
  const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer())
  if (bytes.length !== length) {
    invalid()
  }
  return bytes
}

// Android 文件选择器可能把每次 slice 读取转发到外部内容提供器。
// 复用相邻文件头、正文及描述符所在的窗口，内存占用与归档总长度无关。
const sequentialReader = (file: File) => {
  let windowStart = 0
  let window = new Uint8Array()
  let next: Promise<Uint8Array<ArrayBuffer>> | undefined
  return async (start: number, length: number, allowPartial = false) => {
    if (start < 0 || length < 0 || start + length > file.size) {
      invalid()
    }
    const windowEnd = windowStart + window.length
    if (
      start < windowStart ||
      start >= windowEnd ||
      (!allowPartial && start + length > windowEnd)
    ) {
      window =
        next && start === windowEnd && length <= READ_AHEAD_BYTES
          ? await next
          : await readBytes(
              file,
              start,
              Math.min(file.size - start, Math.max(READ_AHEAD_BYTES, length))
            )
      windowStart = start
      const end = start + window.length
      next =
        end < file.size
          ? readBytes(file, end, Math.min(READ_AHEAD_BYTES, file.size - end))
          : undefined
      void next?.catch(() => {})
    }
    return window.subarray(start - windowStart, start - windowStart + length)
  }
}

/** ZIP64、分卷与加密文件不属于导出格式，一律拒绝。 */
const checkExtra = (bytes: Uint8Array) => {
  const view = viewOf(bytes)
  let offset = 0
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length || view.getUint16(offset, true) === 1) {
      invalid()
    }
    offset += 4 + view.getUint16(offset + 2, true)
    if (offset > bytes.length) {
      invalid()
    }
  }
}

const decodePath = (bytes: Uint8Array, flags: number) => {
  // 非 UTF-8 编码的 ZIP 文件名仅接受 ASCII，确保附件路径解码准确。
  if (!(flags & 0x800) && bytes.some((byte) => byte > 0x7f)) {
    invalid()
  }
  const path = new TextDecoder('utf-8', { fatal: true }).decode(bytes).normalize('NFC')
  if (!path || path.includes('\\') || path.includes('\0') || /^[A-Za-z]:/.test(path)) {
    invalid()
  }
  const parts = (path.endsWith('/') ? path.slice(0, -1) : path).split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    invalid()
  }
  return path
}

type Entry = {
  path: string
  name: Uint8Array
  flags: number
  method: number
  crc: number
  compressedSize: number
  size: number
  offset: number
}

const readDirectory = async (file: File): Promise<{ entries: Entry[]; offset: number }> => {
  if (file.size < 22) {
    invalid()
  }
  const tailStart = Math.max(0, file.size - 22 - 0xffff)
  const tail = await readBytes(file, tailStart, file.size - tailStart)
  const tailView = viewOf(tail)
  let end = tail.length - 22
  while (
    end >= 0 &&
    (tailView.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + tailView.getUint16(end + 20, true) !== tail.length)
  ) {
    end--
  }
  if (end < 0) {
    invalid()
  }
  const count = tailView.getUint16(end + 10, true)
  const size = tailView.getUint32(end + 12, true)
  const offset = tailView.getUint32(end + 16, true)
  if (
    tailView.getUint16(end + 4, true) !== 0 ||
    tailView.getUint16(end + 6, true) !== 0 ||
    tailView.getUint16(end + 8, true) !== count ||
    count === 0xffff ||
    size === 0xffffffff ||
    offset === 0xffffffff ||
    offset + size !== tailStart + end
  ) {
    invalid()
  }
  const entries: Entry[] = []
  const paths = new Set<string>()
  // 整段中央目录一次读入，避免大归档逐条 3 次异步读文件（数千条目会卡住数秒）。
  const directoryBytes = await readBytes(file, offset, size)
  const directoryView = viewOf(directoryBytes)
  let cursor = 0
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > directoryBytes.length) {
      invalid()
    }
    if (directoryView.getUint32(cursor, true) !== 0x02014b50) {
      invalid()
    }
    const flags = directoryView.getUint16(cursor + 8, true)
    const method = directoryView.getUint16(cursor + 10, true)
    const compressedSize = directoryView.getUint32(cursor + 20, true)
    const entrySize = directoryView.getUint32(cursor + 24, true)
    const nameLength = directoryView.getUint16(cursor + 28, true)
    const extraLength = directoryView.getUint16(cursor + 30, true)
    const next = cursor + 46 + nameLength + extraLength + directoryView.getUint16(cursor + 32, true)
    const entryOffset = directoryView.getUint32(cursor + 42, true)
    // 只允许 deflate 选项、data descriptor 与 UTF-8 标志。
    if (
      flags & ~0x80e ||
      (method !== 0 && method !== 8) ||
      compressedSize === 0xffffffff ||
      entrySize === 0xffffffff ||
      (method === 0 && compressedSize !== entrySize) ||
      entryOffset >= offset ||
      directoryView.getUint16(cursor + 34, true) !== 0 ||
      ((directoryView.getUint32(cursor + 38, true) >>> 16) & 0xf000) === 0xa000 ||
      next > directoryBytes.length
    ) {
      invalid()
    }
    const name = directoryBytes.subarray(cursor + 46, cursor + 46 + nameLength)
    const path = decodePath(name, flags)
    // 目录和同名文件也不能互相覆盖。
    const identity = path.endsWith('/') ? path.slice(0, -1) : path
    if (paths.has(identity) || (path.endsWith('/') && entrySize !== 0)) {
      invalid()
    }
    paths.add(identity)
    checkExtra(
      directoryBytes.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength)
    )
    entries.push({
      path,
      name,
      flags,
      method,
      crc: directoryView.getUint32(cursor + 16, true),
      compressedSize,
      size: entrySize,
      offset: entryOffset,
    })
    cursor = next
  }
  if (cursor !== directoryBytes.length) {
    invalid()
  }
  return { entries: entries.sort((a, b) => a.offset - b.offset), offset }
}

type ReadRange = ReturnType<typeof sequentialReader>

// Android 的文档提供器只打开一次。正文可以分块，跨块的 ZIP 头才需要拼接。
const streamReader = (reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>): ReadRange => {
  let block = new Uint8Array()
  let base = 0
  return async (start, length, allowPartial = false) => {
    if (start < base) {
      invalid()
    }
    let copied = 0
    let result: Uint8Array<ArrayBuffer> | undefined
    while (copied < length) {
      while (start + copied >= base + block.length) {
        base += block.length
        block = (await reader.read()).value ?? invalid()
      }
      const bytes = block.subarray(start + copied - base, start + length - base)
      if (allowPartial || bytes.length === length) {
        return bytes
      }
      result ??= new Uint8Array(length)
      result.set(bytes, copied)
      copied += bytes.length
    }
    return result ?? new Uint8Array()
  }
}

const readEntryOffset = async (read: ReadRange, entry: Entry, boundary: number) => {
  if (entry.offset + 30 > boundary) {
    invalid()
  }
  const view = viewOf(await read(entry.offset, 30))
  const nameLength = view.getUint16(26, true)
  const extraLength = view.getUint16(28, true)
  const start = entry.offset + 30 + nameLength + extraLength
  const end = start + entry.compressedSize
  if (
    view.getUint32(0, true) !== 0x04034b50 ||
    view.getUint16(6, true) !== entry.flags ||
    view.getUint16(8, true) !== entry.method ||
    nameLength !== entry.name.length ||
    end > boundary
  ) {
    invalid()
  }
  for (const [position, expected] of [
    [14, entry.crc],
    [18, entry.compressedSize],
    [22, entry.size],
  ]) {
    const actual = view.getUint32(position, true)
    if (actual !== expected && (!(entry.flags & 8) || actual !== 0)) {
      invalid()
    }
  }
  const metadata = await read(entry.offset + 30, nameLength + extraLength)
  if (entry.name.some((byte, index) => byte !== metadata[index])) {
    invalid()
  }
  checkExtra(metadata.subarray(nameLength))
  return start
}

const checkDescriptor = async (read: ReadRange, entry: Entry, end: number, boundary: number) => {
  if (entry.flags & 8) {
    if (end + 12 > boundary) {
      invalid()
    }
    const descriptor = viewOf(await read(end, Math.min(16, boundary - end)))
    const shift = descriptor.getUint32(0, true) === 0x08074b50 ? 4 : 0
    if (
      shift + 12 > descriptor.byteLength ||
      descriptor.getUint32(shift, true) !== entry.crc ||
      descriptor.getUint32(shift + 4, true) !== entry.compressedSize ||
      descriptor.getUint32(shift + 8, true) !== entry.size
    ) {
      invalid()
    }
  }
}

export type ArchiveEntry = {
  path: string
  size: number
  crc: number
  /** 未压缩条目的只读切片，仍须完整消费 stream 验证 CRC。 */
  original?: (type: string) => Blob
  stream: AsyncIterable<Uint8Array>
}

const rawDeflateSupported = (() => {
  try {
    return !!new DecompressionStream('deflate-raw')
  } catch {
    return false
  }
})()

/**
 * 按条目在文件中的物理顺序逐条、逐块解压，跳过目录条目。
 * 调用方必须消费完当前条目的数据，再请求下一个条目。
 * `onBytes` 用于按已读取的压缩字节数上报进度，总长度取整份文件大小。
 */
export async function* readArchive(
  file: File,
  onBytes?: (readBytes: number, totalBytes: number) => void
): AsyncGenerator<ArchiveEntry> {
  const directory = await readDirectory(file)
  const source =
    isAndroid && file.size > 32 * 1024 * 1024 && file.stream ? file.stream().getReader() : undefined
  try {
    yield* readEntries(
      file,
      directory,
      source ? streamReader(source) : sequentialReader(file),
      onBytes
    )
  } finally {
    await source?.cancel().catch(() => {})
  }
}

async function* readEntries(
  file: File,
  directory: Awaited<ReturnType<typeof readDirectory>>,
  read: ReadRange,
  onBytes?: (readBytes: number, totalBytes: number) => void
): AsyncGenerator<ArchiveEntry> {
  let bytesRead = 0
  for (const [index, entry] of directory.entries.entries()) {
    const boundary = directory.entries[index + 1]?.offset ?? directory.offset
    const start = await readEntryOffset(read, entry, boundary)
    if (entry.path.endsWith('/')) {
      await checkDescriptor(read, entry, start + entry.compressedSize, boundary)
      continue
    }
    let completed = false
    const stream = async function* (): AsyncGenerator<Uint8Array> {
      let written = 0
      let crc = 0xffffffff
      const pending: Uint8Array[] = []
      const append = (chunk: Uint8Array) => {
        written += chunk.length
        if (written > entry.size) {
          invalid()
        }
        crc = updateCrc(crc, chunk)
        if (chunk.length) {
          pending.push(chunk)
        }
      }
      // 大条目使用 WebView 的流式解压，仍逐块检查输出长度和 CRC。
      const native = entry.method === 8 && entry.compressedSize >= 96 * 1024 && rawDeflateSupported
      const inflate = entry.method === 8 && !native ? new Inflate(append) : null
      // 正文允许先消费窗口剩余的字节，跨界时不从文件选择器重复读取。
      let offset = 0
      if (native) {
        const reader = new ReadableStream<Uint8Array<ArrayBuffer>>({
          async pull(controller) {
            const bytes = await read(
              start + offset,
              Math.min(READ_CHUNK_BYTES, entry.compressedSize - offset),
              true
            )
            offset += bytes.length
            bytesRead += bytes.length
            onBytes?.(bytesRead, file.size)
            controller.enqueue(bytes)
            if (offset === entry.compressedSize) {
              controller.close()
            }
          },
        })
          .pipeThrough(new DecompressionStream('deflate-raw'))
          .getReader()
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) {
              break
            }
            append(value)
            yield* pending.splice(0)
          }
        } catch {
          invalid()
        } finally {
          await reader.cancel().catch(() => {})
        }
      }
      while (offset < entry.compressedSize) {
        const chunk = await read(
          start + offset,
          Math.min(READ_CHUNK_BYTES, entry.compressedSize - offset),
          true
        )
        bytesRead += chunk.length
        offset += chunk.length
        onBytes?.(Math.min(bytesRead, file.size), file.size)
        if (!inflate) {
          append(chunk)
          yield* pending.splice(0)
          continue
        }
        for (let cursor = 0; cursor < chunk.length; cursor += INFLATE_CHUNK_BYTES) {
          const end = Math.min(cursor + INFLATE_CHUNK_BYTES, chunk.length)
          inflate.push(
            chunk.subarray(cursor, end),
            offset === entry.compressedSize && end === chunk.length
          )
          // yield 暂停解压，等待调用方完成异步写入；不缓存整个条目。
          yield* pending.splice(0)
        }
      }
      if (inflate && entry.compressedSize === 0) {
        inflate.push(new Uint8Array(), true)
        yield* pending.splice(0)
      }
      if (written !== entry.size || (crc ^ 0xffffffff) >>> 0 !== entry.crc) {
        invalid()
      }
      await checkDescriptor(read, entry, start + entry.compressedSize, boundary)
      completed = true
    }
    // Android 文档选择器的 content:// 切片无法直接持久化为 IndexedDB Blob。
    const original =
      !isAndroid && entry.method === 0
        ? (type: string) => file.slice(start, start + entry.size, type)
        : undefined
    yield { path: entry.path, size: entry.size, crc: entry.crc, original, stream: stream() }
    if (!completed) {
      invalid()
    }
  }
}

/** 读出整个条目：会话 JSON 需要完整解析，图片需要识别类型后整张保存。 */
export const readEntry = async (entry: ArchiveEntry): Promise<Blob> => {
  const parts: Blob[] = []
  const batch: Uint8Array<ArrayBuffer>[] = []
  let bytes = 0
  for await (const chunk of entry.stream) {
    batch.push(chunk as Uint8Array<ArrayBuffer>)
    bytes += chunk.length
    if (bytes >= READ_AHEAD_BYTES) {
      parts.push(new Blob(batch))
      batch.length = 0
      bytes = 0
    }
  }
  return new Blob([...parts, ...batch])
}

/** 不需要的条目也要读完，以校验大小与 CRC。 */
export const skipEntry = async (entry: ArchiveEntry): Promise<void> => {
  const reader = entry.stream[Symbol.asyncIterator]()
  while (!(await reader.next()).done) {
    // 丢弃数据。
  }
}
