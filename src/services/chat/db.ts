import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 13
const fileStores = ['files', 'filesStaging', 'fileState'] as const
type FileStore = 'files' | 'filesStaging'
const inactive = (active: FileStore): FileStore => (active === 'files' ? 'filesStaging' : 'files')

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
  /** 仅与同一条原件记录共同存取，覆盖原件不会沿用旧校验值。 */
  crc?: number
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[]; pendingImages?: boolean }

interface ChatDB extends DBSchema {
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    /** updatedAt 索引用于侧栏按时间倒序分页读取；fileIds 用于判断附件是否仍被引用。 */
    indexes: { fileIds: string; updatedAt: number }
  }
  /** 两个原件库交替使用。旧版本的原件仍在 files，不迁移、不复制。 */
  fileState: { key: string; value: FileStore }
  files: { key: string; value: StoredFile }
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

export type ImportMetadata = {
  sessionSizes: ReadonlyMap<string, number>
  fileTypes: ReadonlyMap<string, string>
  pendingSessions: Session[]
  pendingFiles: StoredFile[]
}

const storedSummary = (
  session: Session,
  importedTypes?: ReadonlyMap<string, string>
): StoredSessionSummary => {
  const fileIds = new Set<string>()
  let pendingImages = false
  for (const message of session.messages) {
    if (message.role === 'user') {
      for (const file of message.files) {
        fileIds.add(file.id)
        if (importedTypes) {
          file.mimeType = importedTypes.get(file.id) ?? ''
          if (!importedTypes.has(file.id)) {
            file.missingOriginal = true
          }
        }
        pendingImages ||= file.isImage && !file.serverId && !file.missingOriginal
      }
    }
  }
  return { ...toSessionSummary(session), fileIds: [...fileIds], pendingImages }
}

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      if (!db.objectStoreNames.contains('fileState')) {
        db.createObjectStore('fileState')
      }
      // 初始化当前格式需要的存储与索引，不迁移旧消息。
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
      // 11 及更早的库没有 updatedAt 索引；升级时由浏览器自动为已有记录建立索引。
      if (!summaries.indexNames.contains('updatedAt')) {
        summaries.createIndex('updatedAt', 'updatedAt')
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

/** 全量读取会话摘要，保留给需要的兼容场景；界面分页展示时应使用 loadSessionSummariesPage。 */
export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

/**
 * 按 updatedAt 倒序读取一页会话摘要，这就是侧栏分页的数据层 limit/offset 语义。
 * 索引本身已是有序的，用游标 advance 跳过前 offset 条，只读取需要的记录，避免把全部摘要读进内存。
 */
export const loadSessionSummariesPage = async ({
  limit,
  offset,
}: {
  limit: number
  offset: number
}): Promise<SessionSummary[]> => {
  if (limit <= 0) {
    return []
  }
  const store = (await getDB()).transaction('sessionSummaries').store
  let cursor = await store.index('updatedAt').openCursor(null, 'prev')
  if (cursor && offset > 0) {
    cursor = await cursor.advance(offset)
  }
  const summaries: SessionSummary[] = []
  while (cursor && summaries.length < limit) {
    summaries.push(toSessionSummary(cursor.value))
    cursor = await cursor.continue()
  }
  return summaries
}

/** 本地会话总数，和首屏一起读取，用于判断侧栏是否还有更多记录。 */
export const countSessionSummaries = async (): Promise<number> =>
  (await getDB()).count('sessionSummaries')

/** 只查时间范围内的摘要，不受侧栏分页限制。详情由补传队列逐个读取。 */
export const recentSessionsWithFiles = async (since: number, now: number) => {
  const records = await (
    await getDB()
  ).getAllFromIndex('sessionSummaries', 'updatedAt', IDBKeyRange.bound(since, now))
  // 旧版没有 pendingImages，首次按是否有附件筛选，已准备好的新记录不再加载正文。
  return records
    .reverse()
    .filter((item) => item.pendingImages ?? item.fileIds?.length)
    .map(toSessionSummary)
}

/**
 * 按 updatedAt 倒序逐页产出全部会话摘要，供历史导出使用。
 * 每页单独开事务读取，页与页之间把控制权交还给调用方，避免长时间占用连接或积压大量摘要。
 */
export async function* iterateSessionSummaries(limit = 200): AsyncGenerator<SessionSummary> {
  const seen = new Set<string>()
  let offset = 0
  for (;;) {
    const page = await loadSessionSummariesPage({ limit, offset })
    for (const summary of page) {
      if (!seen.has(summary.id)) {
        seen.add(summary.id)
        yield summary
      }
    }
    if (page.length < limit) {
      return
    }
    offset += page.length
  }
}

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', ...fileStores],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        if (files.length) {
          const active = (await tx.objectStore('fileState').get('active')) ?? 'files'
          for (const file of files) {
            await tx.objectStore(active).put(file)
          }
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 删除会话，仅清理已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', ...fileStores],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        const active = (await tx.objectStore('fileState').get('active')) ?? 'files'
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            await tx.objectStore(active).delete(id)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

const putFiles = async (staging: boolean, files: StoredFile[]) => {
  const tx = (await getDB()).transaction(fileStores, 'readwrite')
  const active = (await tx.objectStore('fileState').get('active')) ?? 'files'
  const store = tx.objectStore(staging ? inactive(active) : active)
  await Promise.all([...files.map((file) => store.put(file)), tx.done])
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles(false, files)

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await loadOriginal(id))?.blob

/** 导出时获取原件及与它一同保存的 CRC。 */
export const loadOriginal = async (id: string): Promise<StoredFile | undefined> => {
  const tx = (await getDB()).transaction(fileStores)
  const active = (await tx.objectStore('fileState').get('active')) ?? 'files'
  return tx.objectStore(active).get(id)
}

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(['sessionsStaging', ...fileStores], 'readwrite')
  const active = (await tx.objectStore('fileState').get('active')) ?? 'files'
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore(inactive(active)).clear(),
    tx.done,
  ])
}

export const addStagingSession = async (session: Session): Promise<void> => {
  await (await getDB()).add('sessionsStaging', session)
}

/** 批量写入导入暂存：大批量导入时避免每条会话单独开一个事务。 */
export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  if (sessions.length === 0) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([...sessions.map((session) => tx.store.add(session)), tx.done])
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> => putFiles(true, files)

/**
 * 在同一事务内替换正式数据。按归档中的未压缩大小分批读取会话，
 * 边生成摘要边回填图片 MIME，省去单独遍历和重写暂存库。
 */
export const commitStaging = async (metadata?: ImportMetadata): Promise<number> => {
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'sessionsStaging', ...fileStores],
    'readwrite'
  )
  const staged = tx.objectStore('sessionsStaging')
  const sessions = tx.objectStore('sessions')
  const summaries = tx.objectStore('sessionSummaries')
  const fileState = tx.objectStore('fileState')
  let count = 0
  const batchSize = 128
  const writeSessions = async (batch: Session[]) => {
    const writes: Promise<unknown>[] = []
    for (const session of batch) {
      const summary = storedSummary(session, metadata?.fileTypes)
      writes.push(sessions.put(session), summaries.put(summary))
    }
    await Promise.all(writes)
    count += batch.length
  }

  const replace = async () => {
    try {
      const active = (await fileState.get('active')) ?? 'files'
      const target = inactive(active)
      const files = tx.objectStore(target)
      await Promise.all([sessions.clear(), summaries.clear()])
      const keys = await staged.getAllKeys()
      const byteLimit = 4 * 1024 * 1024
      let start = 0
      while (start < keys.length) {
        // 未知大小和超过批次限制的会话单独处理。
        let bytes = metadata?.sessionSizes.get(keys[start]) ?? byteLimit
        let end = start + 1
        while (end < keys.length && end - start < batchSize) {
          const next = metadata?.sessionSizes.get(keys[end]) ?? byteLimit
          if (bytes + next > byteLimit) {
            break
          }
          bytes += next
          end++
        }
        await writeSessions(await staged.getAll(IDBKeyRange.bound(keys[start], keys[end - 1])))
        start = end
      }
      if (metadata) {
        for (let i = 0; i < metadata.pendingSessions.length; i += batchSize) {
          await writeSessions(metadata.pendingSessions.slice(i, i + batchSize))
        }
        for (let i = 0; i < metadata.pendingFiles.length; i += batchSize) {
          await Promise.all(
            metadata.pendingFiles.slice(i, i + batchSize).map((file) => files.put(file))
          )
        }
      }

      if (
        metadata &&
        (count !== metadata.sessionSizes.size || (await files.count()) !== metadata.fileTypes.size)
      ) {
        throw new Error('Incomplete history staging')
      }
      // 只切换活动库，避免第二次写入全部图片。清旧库、换会话和切换指针一起提交或回滚。
      await Promise.all([
        staged.clear(),
        tx.objectStore(active).clear(),
        fileState.put(target, 'active'),
      ])
    } catch (error) {
      abortTransaction(tx)
      throw error
    }
  }
  await Promise.all([replace(), tx.done])
  return count
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
