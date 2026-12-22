import * as db from '../db.js'
import type { Session } from '../types.js'
import { EXPORT_FORMAT_VERSION, type Manifest, type SessionIndexEntry } from './format.js'
import { INDEX_PATH, MANIFEST_PATH, imagePath, sessionPath } from './paths.js'
import { toIndexEntry, toSessionFile } from './toArchive.js'
import { jsonEntry, writeArchive, type ExportEntry } from './zipWriter.js'

/**
 * 按导出格式生成 ZIP：manifest → 全部会话 JSON → index → 全部图片。没有账号信息，不写 user.json。
 * 只写出本地有原件的图片，每个会话目录各写一份；其他附件只有元数据。
 */
export const exportArchive = async (
  sessions: Iterable<Session> | AsyncIterable<Session>
): Promise<Blob> => {
  const manifest: Manifest = { export_format_version: EXPORT_FORMAT_VERSION }
  const entries = [jsonEntry(MANIFEST_PATH, manifest)]
  const imageEntries: ExportEntry[] = []
  const index: SessionIndexEntry[] = []
  const originals = new Map<string, db.StoredFile | undefined>()
  for await (const session of sessions) {
    const needed = new Set<string>()
    for (const message of session.messages) {
      if (message.role === 'user') {
        for (const file of message.files) {
          if (file.isImage && !originals.has(file.id)) {
            needed.add(file.id)
          }
        }
      }
    }
    const ids = [...needed]
    for (let i = 0; i < ids.length; i += 32) {
      await Promise.all(
        ids.slice(i, i + 32).map(async (id) => {
          originals.set(id, await db.loadOriginal(id))
        })
      )
    }
    const images = new Map<string, db.StoredFile>()
    const data = toSessionFile(session, ({ id, name, isImage }) => {
      const original = originals.get(id)
      if (!original || !isImage) {
        return null
      }
      const path = imagePath(session.id, id, name)
      images.set(path, original)
      return path
    })
    entries.push(jsonEntry(sessionPath(session.id), data))
    for (const [name, { blob, crc }] of images) {
      imageEntries.push({ name, blob, crc })
    }
    index.push(toIndexEntry(data))
  }
  entries.push(jsonEntry(INDEX_PATH, index))
  return writeArchive(entries.concat(imageEntries))
}
