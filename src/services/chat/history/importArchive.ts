import * as db from '../db.js'
import type { Session } from '../types.js'
import { BackupError, fail } from './errors.js'
import type { SessionIndexEntry } from './format.js'
import { INDEX_PATH, MANIFEST_PATH, USER_PATH, parseSessionPath, sessionFilesDir } from './paths.js'
import { checkManifest, readSessionFile, readSessionIndex } from './schema.js'
import { toLocalSession } from './toLocal.js'
import { ArchiveError, isZipFile, readArchive, skipEntry, type ArchiveEntry } from './zipReader.js'

/** 从原件字节补充图片 MIME；无法识别时为空字符串，图片身份仍由归档的 is_image 决定。 */
const imageType = (bytes: Uint8Array): string => {
  const startsWith = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte)
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 12))
  if (startsWith(0xff, 0xd8, 0xff)) {
    return 'image/jpeg'
  }
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return 'image/png'
  }
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return 'image/gif'
  }
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return 'image/webp'
  }
  if (startsWith(0x42, 0x4d)) {
    return 'image/bmp'
  }
  if (startsWith(0x49, 0x49, 0x2a, 0) || startsWith(0x4d, 0x4d, 0, 0x2a)) {
    return 'image/tiff'
  }
  if (header.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(header.slice(8, 12))) {
    return 'image/avif'
  }
  return ''
}

const readJson = async (entry: ArchiveEntry): Promise<unknown> => {
  const decoder = new TextDecoder()
  const parts: string[] = []
  for await (const chunk of entry.stream) {
    parts.push(decoder.decode(chunk, { stream: true }))
  }
  parts.push(decoder.decode())
  try {
    return JSON.parse(parts.join(''))
  } catch {
    return fail('backupInvalidJson')
  }
}

/**
 * 检查 ZIP 格式、首个 manifest 条目及格式版本。
 * 校验失败时保留正在生成的回答和现有暂存数据。成功后沿用同一迭代器，
 * 不重复读取中央目录、预读窗口和 manifest。
 */
export const checkArchiveFormat = async (file: File, onProgress?: (progress: number) => void) => {
  if (!(await isZipFile(file))) {
    fail('backupUnrecognized')
  }
  onProgress?.(0)
  let percent = 0
  const entries = readArchive(file, (readBytes, totalBytes) => {
    const next = Math.round(2 + 88 * (readBytes / totalBytes))
    if (next !== percent) {
      percent = next
      onProgress?.(percent / 100)
    }
  })
  try {
    const first = await entries.next()
    if (first.done || first.value.path !== MANIFEST_PATH) {
      return fail('backupUnrecognized')
    }
    checkManifest(await readJson(first.value))
    return entries
  } catch (error) {
    await entries.return(undefined)
    throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
  }
}

/**
 * 流式导入：manifest → user（不导入）→ 全部会话 JSON → index → 全部图片。
 * 也支持会话与图片交错排列、index 位于末尾的条目顺序。
 * 会话分批暂存，图片类型在最终提交时回填。
 * 写入导入暂存存储；调用方负责先清空暂存，成功后替换正式数据，失败时清理暂存。
 * `onProgress` 按 0~1 上报估算进度（读取压缩字节 + 校验/提交阶段）。
 */
export const importArchive = async (
  entries: AsyncIterable<ArchiveEntry>,
  onProgress?: (progress: number) => void
): Promise<db.ImportMetadata> => {
  const sessionSizes = new Map<string, number>()
  const images = new Map<string, string>()
  /** 已保存的原件：文件 ID → MIME。同一图片出现在多个会话目录时只保存一次。 */
  const stored = new Map<string, string>()
  let index: SessionIndexEntry[] | undefined
  let currentSessionId: string | undefined
  // 最后一批直接参与原子提交，省去暂存写入和读回。按条数和解压后字节双重限制。
  const SESSION_BATCH = 4096
  const SESSION_BATCH_BYTES = 8 * 1024 * 1024
  const FILE_BATCH = 64
  const FILE_BATCH_BYTES = 16 * 1024 * 1024
  const pendingSessions: Session[] = []
  const pendingFiles: db.StoredFile[] = []
  const originals: db.StoredFile[] = []
  let writing = Promise.resolve()
  let pendingFileBytes = 0
  let pendingSessionBytes = 0

  const flushSessions = async () => {
    // 只腾出一批空间，刚超过上限时也能让其余会话直接提交。
    const batch = pendingSessions.splice(0, 256)
    await db.addStagingSessions(batch)
    for (const session of batch) {
      pendingSessionBytes -= sessionSizes.get(session.id) ?? 0
    }
  }

  const flushFiles = async () => {
    if (pendingFiles.length === 0) {
      return
    }
    await writing
    writing = db.saveStagingFiles(pendingFiles.splice(0))
    // 上一批写入和下一批解压重叠，只允许一批在途。返回或清理前必须等写入结束。
    void writing.catch(() => {})
    pendingFileBytes = 0
  }

  const saveImage = async (entry: ArchiveEntry, id: string) => {
    if (stored.has(id)) {
      await skipEntry(entry)
      return
    }
    const header = new Uint8Array(Math.min(entry.size, 16))
    let headerBytes = 0
    const parts: Blob[] = []
    let chunks: BlobPart[] = []
    let chunkBytes = 0
    for await (const chunk of entry.stream) {
      if (headerBytes < header.length) {
        const prefix = chunk.subarray(0, header.length - headerBytes)
        header.set(prefix, headerBytes)
        headerBytes += prefix.length
      }
      if (entry.original) {
        continue
      }
      chunks.push(chunk as Uint8Array<ArrayBuffer>)
      chunkBytes += chunk.length
      if (chunkBytes >= 1024 * 1024) {
        parts.push(new Blob(chunks))
        chunks = []
        chunkBytes = 0
      }
    }
    const type = imageType(header)
    stored.set(id, type)
    if (entry.original) {
      // STORE 图片只保留范围句柄，提交时由 IndexedDB 直接写入自己持有的副本。
      originals.push({ id, blob: entry.original(type), crc: entry.crc })
      return
    }
    const blob = new Blob([...parts, ...chunks], { type })
    pendingFiles.push({ id, blob, crc: entry.crc })
    pendingFileBytes += blob.size
    if (pendingFiles.length >= FILE_BATCH || pendingFileBytes >= FILE_BATCH_BYTES) {
      await flushFiles()
    }
  }

  let lastYield = performance.now()
  try {
    for await (const entry of entries) {
      // 压缩率高时一个预读窗口可能包含数千条会话，定期让出主线程绘制进度。
      if (performance.now() - lastYield > 40) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        lastYield = performance.now()
      }
      const { path } = entry
      const sessionId = parseSessionPath(path)
      if (path === USER_PATH && !index && sessionSizes.size === 0) {
        // 账号信息（已脱敏）不导入；文件可能缺失。
        await skipEntry(entry)
      } else if (sessionId !== null && !index) {
        while (
          pendingSessions.length > 0 &&
          (pendingSessionBytes + entry.size > SESSION_BATCH_BYTES ||
            pendingSessions.length >= SESSION_BATCH)
        ) {
          await flushSessions()
        }
        const local = toLocalSession(readSessionFile(await readJson(entry)))
        if (local.session.id !== sessionId || sessionSizes.has(sessionId)) {
          fail('backupIncomplete')
        }
        sessionSizes.set(sessionId, entry.size)
        currentSessionId = sessionId
        for (const [imagePath, id] of local.images) {
          images.set(imagePath, id)
        }
        if (entry.size > SESSION_BATCH_BYTES) {
          await db.addStagingSession(local.session)
        } else {
          pendingSessions.push(local.session)
          pendingSessionBytes += entry.size
        }
      } else if (path === INDEX_PATH && !index) {
        index = readSessionIndex(await readJson(entry))
      } else if (
        index
          ? sessionSizes.has(/^chat_sessions\/([^/]+)_files\//.exec(path)?.[1] ?? '')
          : currentSessionId && path.startsWith(sessionFilesDir(currentSessionId))
      ) {
        // 没有被引用的条目不保存，引用了但缺失的图片只展示文件名。
        const id = images.get(path)
        await (id === undefined ? skipEntry(entry) : saveImage(entry, id))
      } else {
        fail('backupIncomplete')
      }
    }
  } catch (error) {
    throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
  } finally {
    await writing
  }
  // index 只列出成功写出的会话，与会话文件一一对应。
  const listed = new Set(index?.map((entry) => entry.id))
  if (
    !index ||
    listed.size !== index.length ||
    listed.size !== sessionSizes.size ||
    index.some((entry) => !sessionSizes.has(entry.id))
  ) {
    fail('backupIncomplete')
  }
  onProgress?.(0.94)
  return {
    sessionSizes,
    fileTypes: stored,
    pendingSessions,
    pendingFiles: originals.concat(pendingFiles),
  }
}
