import { updateCrc } from './zipReader.js'

// ZIP32 字段中的哨兵值表示需要 ZIP64；当前格式不支持 ZIP64。
const ZIP64_SIZE = 0xffffffff
const ZIP64_COUNT = 0xffff

export class ArchiveLimitError extends Error {
  constructor() {
    super('History archive requires unsupported ZIP64 fields')
    this.name = 'ArchiveLimitError'
  }
}

const invalid = (): never => {
  throw new Error('Invalid history archive entry')
}

/** 与读取端保持相同路径规则，成品必须能再次导入。 */
const entryName = (name: string) => {
  const normalized = name.normalize('NFC')
  if (
    !normalized ||
    normalized.includes('\\') ||
    normalized.includes('\0') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    invalid()
  }
  const bytes = new TextEncoder().encode(normalized)
  if (bytes.length > 0xffff) {
    throw new ArchiveLimitError()
  }
  // 拒绝孤立代理项，避免编码时替换成 U+FFFD 后改变附件的关联路径。
  if (new TextDecoder().decode(bytes) !== normalized) {
    invalid()
  }
  return { name: normalized, bytes }
}

export type ExportEntry = { name: string; blob: Blob; crc?: number }

export const jsonEntry = (name: string, data: unknown): ExportEntry => {
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  return { name, blob: new Blob([bytes]), crc: ~updateCrc(-1, bytes) >>> 0 }
}

const fileCrc = async (blob: Blob) => {
  const reader = blob.stream().getReader()
  let crc = -1
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      length += value.length
      crc = updateCrc(crc, value)
    }
    if (length !== blob.size) {
      invalid()
    }
    return ~crc >>> 0
  } finally {
    reader.releaseLock()
  }
}

/** ZIP32 STORE 的本地文件头和中央目录共用从“解压所需版本”开始的 26 字节。
 * 已知大小和 CRC，无需数据描述符。原件作为 Blob 引用直接加入结果，不经 JS 复制。
 */
export const writeArchive = async (entries: ExportEntry[]): Promise<Blob> => {
  if (entries.length >= ZIP64_COUNT) {
    throw new ArchiveLimitError()
  }
  const names = new Set<string>()
  let dataSize = 0
  let directorySize = 0
  const prepared = entries.map(({ name, blob, crc }) => {
    const normalized = entryName(name)
    if (names.has(normalized.name)) {
      invalid()
    }
    names.add(normalized.name)
    const offset = dataSize
    dataSize += 30 + normalized.bytes.length + blob.size
    directorySize += 46 + normalized.bytes.length
    if (dataSize >= ZIP64_SIZE || directorySize >= ZIP64_SIZE) {
      throw new ArchiveLimitError()
    }
    return { bytes: normalized.bytes, blob, offset, crc }
  })

  // 旧记录和本机新增图片没有随原件保存的校验值，限制同时读取的原件数量。
  const pending = prepared.values()
  const calculate = async () => {
    for (const item of pending) {
      item.crc ??= await fileCrc(item.blob)
    }
  }
  await Promise.all([calculate(), calculate(), calculate()])

  const chunks: BlobPart[] = []
  const directory = new Uint8Array(directorySize + 22)
  const central = new DataView(directory.buffer)
  let pos = 0
  for (const { bytes, blob, offset, crc } of prepared) {
    const local = new Uint8Array(30 + bytes.length)
    const header = new DataView(local.buffer)
    header.setUint32(0, 0x04034b50, true)
    header.setUint16(4, 20, true)
    header.setUint16(6, 0x800, true) // UTF-8
    header.setUint16(12, 33, true) // 1980-01-01
    header.setUint32(14, crc ?? invalid(), true)
    header.setUint32(18, blob.size, true)
    header.setUint32(22, blob.size, true)
    header.setUint16(26, bytes.length, true)
    local.set(bytes, 30)
    chunks.push(local, blob)

    central.setUint32(pos, 0x02014b50, true)
    central.setUint16(pos + 4, 20, true)
    directory.set(local.subarray(4, 30), pos + 6)
    central.setUint32(pos + 42, offset, true)
    directory.set(bytes, pos + 46)
    pos += 46 + bytes.length
  }
  central.setUint32(pos, 0x06054b50, true)
  central.setUint16(pos + 8, entries.length, true)
  central.setUint16(pos + 10, entries.length, true)
  central.setUint32(pos + 12, directorySize, true)
  central.setUint32(pos + 16, dataSize, true)
  chunks.push(directory)
  const result = new Blob(chunks, { type: 'application/zip' })
  if (result.size !== dataSize + directorySize + 22) {
    invalid()
  }
  return result
}
