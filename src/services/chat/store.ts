import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { showToast } from '../../components/base/toastState.js'
import {
  API_ORIGIN,
  ApiError,
  DEFAULT_MAX_TOKENS,
  logApiError,
  streamMessage,
} from '../api/client.js'
import { isAndroid } from '../privateDevice.js'
import { diagnostics, protocolErrorSummary } from '../api/diagnostics.js'
import type { ChatModel, CreateMessageRequest } from '../api/types.js'
import {
  extractFileIds,
  getFileErrorCode,
  getUploadErrorInfo,
  isRetryableApiError,
} from '../api/errors.js'
import {
  MAX_HISTORY_UPLOADS,
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  endImagePreparation,
  ongoingUpload,
  resetUploads,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { useSettings } from '../settings.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { readDeviceContext } from './deviceContext.js'
import { createLatestReminder } from './latestReminder.js'
import { rememberThinkingClock } from './thinkingDisplay.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  isResumableReply,
  settleReply,
  toRequestMessages,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 固定提示词。设备上下文由独立的 latest_reminder 消息传递。 */
const SYSTEM_PROMPT =
  '你是 Chat Demo 中的 AI 助手。单次回复的最大字数不能超过 1 万字。\n思考和回答优先使用本轮用户的语言。遵循用户明确提出的语言要求。\n联网工具可用且问题需要实时信息或外部核实时，使用搜索并标注依据。\n以本轮设备信息为准。设备时间、时区和粗略城市是背景信息。相关问题在最终答案中按需使用这些信息，思考过程省略这些设备信息的具体值。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** low 为 API 默认内容检查（等同于不传），high 会额外开启基础风控 */
const SAFETY_CHECK = { level: 'low' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 首次补传立即开始，连续失效时才按重试次数退避。 */
const FILE_RETRY_BASE_DELAY = 1000
/** 侧栏每次读取的会话摘要数量；首屏与「加载更多」共用同一页大小。 */
const SESSIONS_PAGE_SIZE = 30
/** 同一回复自动续写的最多次数，避免断网抖动时无限重试。 */
const NETWORK_RECOVERY_LIMIT = 2
/** 读取下一页失败后的最短重试间隔；避免存储持续异常时滚动哨兵反复触发读写。 */
const LOAD_MORE_RETRY_DELAY = 5000

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 已加载的会话摘要，按 updatedAt 降序；分页读取，追加时去重。 */
  sessions: SessionSummary[]
  /** 本地会话总数，用于判断是否还有更多分页。 */
  sessionsTotal: number
  /** 正在读取下一页会话摘要，防止滚动与按钮重复触发。 */
  sessionsLoadingMore: boolean
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionsTotal: 0,
  sessionsLoadingMore: false,
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
/** 最近一次会话分页读取失败的时间，用于失败后退避，避免自动加载循环。 */
let loadMoreFailedAt = 0
/** 已加载列表的结构版本：新增、删除或整体替换会话时递增，用于丢弃分页读取期间过期的结果。 */
let sessionsVersion = 0
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        id !== preparation?.sessionId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: MODEL,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      // 首屏只读一页摘要，总数单独查询；索引已按 updatedAt 降序，不必再全量排序。
      const [page, total] = await Promise.all([
        db.loadSessionSummariesPage({ limit: SESSIONS_PAGE_SIZE, offset: 0 }),
        db.countSessionSummaries(),
      ])
      if (epoch === historyEpoch) {
        sessionsVersion += 1
        set({ ready: true, sessions: page, sessionsTotal: total })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/**
 * 侧栏滚动到底部或点击「加载更多」时读取下一页。
 * 已全部加载、正在读取或历史替换期间直接返回；失败只恢复加载状态并留痕，不改动已加载内容。
 */
export const loadMoreSessions = async () => {
  const { sessions, sessionsTotal, sessionsLoadingMore, importingHistory } = get()
  if (importingHistory || sessionsLoadingMore || sessions.length >= sessionsTotal) {
    return
  }
  if (Date.now() - loadMoreFailedAt < LOAD_MORE_RETRY_DELAY) {
    return
  }
  const epoch = historyEpoch
  const version = sessionsVersion
  set({ sessionsLoadingMore: true })
  try {
    const page = await db.loadSessionSummariesPage({
      limit: SESSIONS_PAGE_SIZE,
      offset: sessions.length,
    })
    // 读取期间新增、删除或替换了会话（历史替换另由 epoch 判断），offset 已失效，丢弃本页等下次重试。
    if (epoch !== historyEpoch || version !== sessionsVersion) {
      return
    }
    set((state) => {
      const loaded = new Set(state.sessions.map((session) => session.id))
      const appended = page.filter((session) => !loaded.has(session.id))
      const next = [...state.sessions, ...appended]
      // 读到短页或整页都是重复项（并发改动导致 offset 漂移）时说明后面没有更多记录。
      const ended = page.length < SESSIONS_PAGE_SIZE || appended.length === 0
      return {
        sessions: next,
        sessionsTotal: ended ? next.length : Math.max(state.sessionsTotal, next.length),
      }
    })
  } catch (error) {
    loadMoreFailedAt = Date.now()
    db.reportStorageError('load more sessions')(error)
  } finally {
    // 只有一次加载在途（上面的防重入保证），无条件恢复即可；历史替换失败时也不会卡在加载中。
    set({ sessionsLoadingMore: false })
  }
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string, recent = false): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      // 最近七天可能跨过侧栏首屏。读取当前库里的元数据，不把后台命中的会话插入侧栏。
      const summary =
        get().sessions.find((session) => session.id === id) ?? (recent ? stored : undefined)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      if (recent && get().activeId !== id) {
        // 后台会话不挤掉用户刚打开的窗口，空位优先留给更新的对话。
        sessionAccess.set(id, session.updatedAt - Number.MAX_SAFE_INTEGER)
      } else {
        touchSession(id)
      }
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (
  write: () => Promise<db.ImportMetadata | undefined>,
  onProgress?: (progress: number) => void
): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  stopImagePreparation()
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let count: number
    try {
      const metadata = await write()
      onProgress?.(0.96)
      count = await db.commitStaging(metadata)
      onProgress?.(0.99)
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    // 替换成功后只读取首屏；其余摘要留在本地存储，侧栏滚动时再分页加载，避免大批量导入时一次性读进内存。
    const firstPage = await db
      .loadSessionSummariesPage({ limit: SESSIONS_PAGE_SIZE, offset: 0 })
      .catch((error: unknown) => {
        db.reportStorageError('read sessions after history replacement')(error)
        return [] as SessionSummary[]
      })
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    resetUploads()
    sessionsVersion += 1
    set({
      ready: true,
      initError: false,
      sessions: firstPage,
      sessionsTotal: count,
      sessionsLoadingMore: false,
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    onProgress?.(1)
    return count
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    stopImagePreparation()
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    if (preparation?.sessionId === id) {
      preparation.recent = false
    } else {
      stopImagePreparation()
    }
    touchSession(id)
    set({ activeId: id })
    const loaded = ensureSessionLoaded(id)
    scheduleImagePreparation(id, loaded)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  if (preparation?.sessionId === id) {
    stopImagePreparation()
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    sessionsVersion += 1
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionsTotal: Math.max(0, state.sessionsTotal - 1),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    sessionsVersion += 1
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      // 新会话已持久化并占用列表首位，总数同步加一。
      sessionsTotal: state.sessionsTotal + 1,
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 已有服务端 ID 的图片已在上传前检查过尺寸。
      imageSizeChecked: isImage && serverId !== null,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  if (get().activeId === sessionId) {
    stopImagePreparation()
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
  scheduleImagePreparation(sessionId, Promise.resolve())
}

/**
 * 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。
 * 适用于被停止、达到输出上限，以及断网/流中断后保留半截正文的错误回复：
 * 清除错误与结束原因后按 pending 重发，已有 blocks 作为 Prefill 前缀。
 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 同一 message.id 网络恢复后自动续写的次数；超过上限不再自动重试，等用户手动继续。 */
const networkRecoveryCounts = new Map<string, number>()

/**
 * 网络恢复后自动续写：监听 window online 与回到前台，对当前会话最后一条可见 assistant 消息，
 * 若是保留半截正文的断网/流中断错误且不在生成中，就提示并继续生成。
 * 同一消息最多自动续写 NETWORK_RECOVERY_LIMIT 次，避免断网抖动时反复请求。返回清理函数。
 */
export const bindNetworkRecovery = () => {
  const resume = () => {
    const { ready, importingHistory, activeId, sessionCache } = get()
    if (!ready || importingHistory || activeId === null) {
      return
    }
    if (!navigator.onLine || getStreamController(activeId)) {
      return
    }
    const session = Object.hasOwn(sessionCache, activeId) ? sessionCache[activeId] : undefined
    if (!session) {
      return
    }
    const last = getVisibleMessages(session).at(-1)
    if (last?.role !== 'assistant' || !isResumableReply(last) || !canContinueReply(last)) {
      return
    }
    const retried = networkRecoveryCounts.get(last.id) ?? 0
    if (retried >= NETWORK_RECOVERY_LIMIT) {
      return
    }
    networkRecoveryCounts.set(last.id, retried + 1)
    showToast({ key: 'replyResumedToast' })
    continueReply(activeId, last.id)
  }
  const onOnline = () => resume()
  const onVisibilityChange = () => {
    // 移动端回到前台时网络可能已经恢复，但错过了 online 事件。
    if (document.visibilityState === 'visible') {
      resume()
    }
  }
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/**
 * 将 serverId 写回所有引用同一附件的消息。传入 null 会清除超限旧图的 ID，触发补传。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveServerIds = (sessionId: string, serverIds: ReadonlyMap<string, string | null>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const serverId = serverIds.get(file.id)
              return serverId === undefined
                ? file
                : { ...file, serverId, imageSizeChecked: file.isImage && serverId !== null }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

// 旧版导入的附件没有 missingOriginal 标记。只缓存已确认的缺失，随会话对象释放。
const missingOriginals = new WeakSet<FileAttachment>()
const needsUpload = (file: FileAttachment) =>
  !file.serverId && !file.missingOriginal && !missingOriginals.has(file)
const needsPreparation = (file: FileAttachment) =>
  file.serverId ? file.isImage && !file.imageSizeChecked : needsUpload(file)

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (
  sessionId: string,
  apiKey: string,
  file: FileAttachment,
  signal: AbortSignal,
  mode: 'current' | 'history' | 'prepare' = 'current'
): Promise<string | null> => {
  if (!needsUpload(file)) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const owner = mode === 'prepare' ? signal : undefined
  const running = ongoingUpload(file.id, owner)
  if (running) {
    return running
  }
  const blob =
    pendingFiles.get(sessionId)?.find((entry) => entry.id === file.id)?.blob ??
    (await db.loadFile(file.id))
  signal.throwIfAborted()
  if (!blob) {
    missingOriginals.add(file)
    return null
  }
  // 提前准备只允许已识别的本地图片，文档和未知格式保留原发送流程。
  if (owner && (!file.isImage || !blob.type.startsWith('image/'))) {
    return null
  }
  const finished = useUploads.getState().tasks[file.id]
  if (finished?.status === 'done') {
    return finished.serverId
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage, mode !== 'current', owner)
}

type ImagePreparation = {
  sessionId: string
  recent: boolean
  controller: AbortController
  uploaded: Map<string, string>
}
let preparation: ImagePreparation | undefined

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const recentQueue = new Map<string, number>()
let resumeRecent: (() => void) | undefined

const canPrepareImages = () => {
  const settings = useSettings.getState()
  return (
    isAndroid &&
    API_ORIGIN === 'https://api.deepseek.com' &&
    settings.prepareHistoryImages &&
    !!settings.apiKey &&
    get().ready &&
    !get().importingHistory &&
    document.visibilityState !== 'hidden' &&
    navigator.onLine !== false
  )
}

/**
 * 前台一次只准备一个会话。开始前保留队首，用户切换到其他会话时让出队列，
 * 抢占结束后从已保存的上传进度接着处理。切换归档或凭证会使旧的异步扫描失效。
 */
export const bindRecentImagePreparation = () => {
  if (!isAndroid || API_ORIGIN !== 'https://api.deepseek.com') {
    return
  }
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const enabled = () => canPrepareImages() && useSettings.getState().prepareRecentImages
  const pump = () => {
    timer = undefined
    if (!enabled() || preparation || Object.keys(get().streaming).length) {
      return
    }
    const now = Date.now()
    for (const [id, updated] of recentQueue) {
      if (updated < now - WEEK_MS || updated > now || deletingSessions.has(id)) {
        recentQueue.delete(id)
        continue
      }
      scheduleImagePreparation(id, ensureSessionLoaded(id, true), true)
      break
    }
  }
  const resume = () => {
    if (!timer && recentQueue.size) {
      timer = setTimeout(pump, 15)
    }
  }
  const refresh = () => {
    const scan = ++revision
    recentQueue.clear()
    if (preparation?.recent) {
      stopImagePreparation()
    }
    if (!enabled()) {
      return
    }
    const now = Date.now()
    void db
      .recentSessionsWithFiles(now - WEEK_MS, now)
      .then((summaries) => {
        if (revision !== scan || !enabled()) {
          return
        }
        for (const { id, updatedAt } of summaries) {
          recentQueue.set(id, updatedAt)
        }
        resume()
      })
      .catch(db.reportStorageError('scan recent chats'))
  }
  resumeRecent = resume
  const unsubscribe = useChatStore.subscribe((state, previous) => {
    if (state.ready !== previous.ready || state.importingHistory !== previous.importingHistory) {
      refresh()
    } else if (state.streaming !== previous.streaming && !Object.keys(state.streaming).length) {
      resume()
    }
  })
  const preferences = useSettings.subscribe((state, previous) => {
    if (
      state.apiKey !== previous.apiKey ||
      state.prepareHistoryImages !== previous.prepareHistoryImages ||
      state.prepareRecentImages !== previous.prepareRecentImages
    ) {
      refresh()
    }
  })
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('online', refresh)
  window.addEventListener('offline', refresh)
  refresh()
  return () => {
    revision++
    clearTimeout(timer)
    recentQueue.clear()
    resumeRecent = undefined
    unsubscribe()
    preferences()
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('online', refresh)
    window.removeEventListener('offline', refresh)
    stopImagePreparation()
  }
}

/** 只接管实际请求会用到的图片。编辑或重新生成时，后续轮次不能再继续上传。 */
const stopImagePreparation = (request?: Request, completed = false) => {
  const job = preparation
  if (!job) {
    return
  }
  preparation = undefined
  job.controller.abort()
  const keep = request ? new Set<string>() : undefined
  if (request && keep) {
    for (const user of [
      request.question,
      ...getContextRounds(request.history).map(([user]) => user),
    ]) {
      for (const file of user.files) {
        if (needsUpload(file)) {
          keep.add(file.id)
        }
      }
    }
  }
  endImagePreparation(job.controller.signal, keep)
  saveServerIds(job.sessionId, job.uploaded)
  trimSessionCache()
  if (request || completed) {
    recentQueue.delete(job.sessionId)
  }
  resumeRecent?.()
}

/** 主动打开和最近七天队列共用同一组有界上传任务。 */
const scheduleImagePreparation = (sessionId: string, loaded: Promise<void>, recent = false) => {
  const { apiKey } = useSettings.getState()
  if (
    !apiKey ||
    !canPrepareImages() ||
    preparation ||
    (!recent && get().activeId !== sessionId) ||
    getStreamController(sessionId)
  ) {
    return
  }
  const job: ImagePreparation = {
    sessionId,
    recent,
    controller: new AbortController(),
    uploaded: new Map(),
  }
  preparation = job
  const { signal } = job.controller
  const stop = () => {
    if (preparation === job) {
      stopImagePreparation()
    }
  }
  const unsubscribe = useSettings.subscribe((settings) => {
    if (!settings.prepareHistoryImages || settings.apiKey !== apiKey) {
      stop()
    }
  })
  signal.addEventListener('abort', unsubscribe, { once: true })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') {
        stop()
      }
    },
    { signal }
  )
  window.addEventListener('pagehide', stop, { signal })
  window.addEventListener('offline', stop, { signal })
  const run = async () => {
    await loaded
    const session = getSession(sessionId)
    if (
      signal.aborted ||
      !session ||
      (!job.recent && get().activeId !== sessionId) ||
      get().importingHistory ||
      deletingSessions.has(sessionId) ||
      getStreamController(sessionId)
    ) {
      return
    }
    const age = Date.now() - session.updatedAt
    if (job.recent && (age < 0 || age > WEEK_MS)) {
      return
    }
    const images = new Map<string, FileAttachment>()
    for (const [user] of getContextRounds(getVisibleMessages(session)).reverse()) {
      for (const file of user.files) {
        if (file.isImage && needsUpload(file)) {
          images.set(file.id, file)
        }
      }
    }
    const queue = images.values()
    const worker = async () => {
      while (!signal.aborted) {
        const next = queue.next()
        if (next.done) {
          return
        }
        const file = next.value
        try {
          const id = await ensureServerId(sessionId, apiKey, file, signal, 'prepare')
          if (id && !signal.aborted) {
            job.uploaded.set(file.id, id)
          }
        } catch (error) {
          // 不自动重试，留给点击发送时处理。配额/认证类失败不应继续整批请求。
          const code = getUploadErrorInfo(error)?.code
          if (
            !signal.aborted &&
            error instanceof ApiError &&
            (error.kind === 'network' ||
              code === 'fileCountLimit' ||
              code === 'storageLimit' ||
              [401, 402, 403, 429].includes(error.status ?? 0))
          ) {
            recentQueue.clear()
            stop()
          }
          return
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(MAX_HISTORY_UPLOADS, images.size) }, worker))
  }
  // 略过快速划过的会话，正在读取的会话也能在切换时立即取消。
  const finish = () => {
    if (preparation === job) {
      stopImagePreparation(undefined, true)
    }
  }
  const timer = setTimeout(() => void run().then(finish, finish), recent ? 0 : 150)
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史附件优先处理最近的轮次，限制并发读取与补传，合并写回。失败的下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  signal.throwIfAborted()
  // 纯文本或所有附件均已就绪时直接沿用所选分支，不重建消息索引。
  if (
    !request.question.files.some(needsPreparation) &&
    !request.history.some(
      (message) => message.role === 'user' && message.files.some(needsPreparation)
    )
  ) {
    return request
  }
  const epoch = historyEpoch
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
  let rounds = getContextRounds(request.history)
  const files = [...request.question.files, ...rounds.flatMap(([user]) => user.files)]
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
    rounds = getContextRounds(request.history)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(sessionId, apiKey, file, signal)
      if (serverId && serverId !== file.serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of rounds.reverse()) {
    for (const file of user.files) {
      if (needsUpload(file) && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  const uploaded = new Map<string, string>()
  if (pending.size) {
    // 共享迭代器，避免同时将全部历史原件读入内存。停止后不再取下一张。
    const queue = pending.values()
    const worker = async () => {
      while (!signal.aborted) {
        const next = queue.next()
        if (next.done) {
          return
        }
        const file = next.value
        try {
          const serverId = await ensureServerId(sessionId, apiKey, file, signal, 'history')
          if (serverId) {
            uploaded.set(file.id, serverId)
          }
        } catch {
          // 单个历史附件失败不影响其他轮次和本轮提问。
        }
      }
    }
    try {
      const workers = Array.from({ length: Math.min(MAX_HISTORY_UPLOADS, pending.size) }, worker)
      await Promise.race([Promise.all(workers), aborted])
    } finally {
      if (epoch === historyEpoch) {
        saveServerIds(sessionId, uploaded)
      }
    }
  }
  return serverIds.size || uploaded.size ? refreshRequest(sessionId, request) : request
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const submitted = performance.now()
  if (preparation?.sessionId === sessionId) {
    stopImagePreparation(request)
    request = refreshRequest(sessionId, request)
  } else if (preparation?.recent) {
    stopImagePreparation()
  }
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      const started = attempt ? performance.now() : submitted
      const elapsed = () => Math.round(performance.now() - started)
      const timing: Record<string, number> = { attempt }
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        // 只有重新补传时才需要取回已清除失效 ID 的消息。
        const snapshot = attempt === 0 ? request : refreshRequest(sessionId, request)
        const filesReady = prepareFiles(sessionId, snapshot, controller.signal).then((value) => {
          timing.files_ms = elapsed()
          return value
        })
        const [prepared, device] = await Promise.all([filesReady, readDeviceContext(filesReady)])
        preparing = false
        controller.signal.throwIfAborted()
        const settings = useSettings.getState()
        const deviceLocation =
          settings.autoCity && device.location
            ? [device.location.city, device.location.country].join(', ')
            : undefined
        const now = new Date()
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
        const reminder = createLatestReminder(settings, now, deviceLocation, zone)
        rememberThinkingClock(reply.id, now, zone)
        const messages = toRequestMessages(
          prepared.history,
          prepared.question,
          prepared.prefix,
          reminder
        )
        const events = streamMessage(
          useSettings.getState().apiKey ?? '',
          {
            model: initial.model ?? MODEL,
            system: SYSTEM_PROMPT,
            messages,
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            // 发送、重新生成、编辑、续写统一走这里，输出上限一致。
            max_tokens: DEFAULT_MAX_TOKENS,
            safety_check: SAFETY_CHECK,
            tools: serverTools(initial.search ?? false),
            ...(titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          },
          controller.signal,
          () => {
            timing.request_ms = elapsed()
          }
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          timing.first_event_ms ??= elapsed()
          if (event.type === 'content_block_start' || event.type === 'content_block_delta') {
            const block = event.type === 'content_block_start' ? event.content_block : event.delta
            if ((block.type === 'text' || block.type === 'text_delta') && block.text) {
              timing.first_text_ms ??= elapsed()
            } else if (
              (block.type === 'thinking' || block.type === 'thinking_delta') &&
              block.thinking
            ) {
              timing.first_thinking_ms ??= elapsed()
            }
          }
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            frame ||= requestAnimationFrame(flush)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          // 已明确失效的 ID 无法靠等待恢复。首次直接补传，反复失败才退避。
          if (attempt > 0) {
            await waitForRetry(attempt, controller.signal)
          }
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        logApiError('reply_error', error)
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message:
              protocolErrorSummary(error.message) ??
              (error.kind === 'protocol' && !error.status ? error.message : ''),
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: '',
          })
        }
        break
      } finally {
        // 各阶段均从本次尝试开始计时，只保留毫秒数，不记录请求或回复内容。
        diagnostics('chat_timing', timing)
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    // 出错或中断时 reply 可能还没被动画帧刷新过：这里用收尾后的完整内容覆盖内存并落盘，
    // settleReply 已保留的半截正文不会因断网丢失，下次打开仍可继续生成。
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
}
