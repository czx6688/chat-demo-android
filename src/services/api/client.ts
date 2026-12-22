import { translate, type TranslationMessage } from '../../i18n/index.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { diagnostics, protocolErrorSummary, toolIdForLog, usageForLog } from './diagnostics.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

/**
 * 单次请求等待响应头的上限。计时只覆盖 fetch 返回响应头之前：
 * 流式回答在响应头到达后就清除计时器，长回答不会被 120 秒误杀。
 */
export const REQUEST_TIMEOUT_MS = 120_000
/** 一次回答最多输出的 Token 数；10_000 tokens 约合 1 万字，与系统提示词里的字数上限保持一致。 */
export const DEFAULT_MAX_TOKENS = 10_000

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number,
    readonly apiType?: string
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  let apiType: string | undefined
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
      apiType = safeApiType(body.error.type)
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status, apiType)
}

const safeApiType = (value: unknown) =>
  typeof value === 'string' &&
  /^(?:[a-z_]+_error|overloaded|timeout)$/.test(value) &&
  value.length < 64
    ? value
    : undefined

export const logApiError = (phase: string, error: unknown) => {
  diagnostics(
    phase,
    error instanceof ApiError
      ? {
          kind: error.kind,
          status: error.status,
          api_type: error.apiType,
          reason: protocolErrorSummary(error.message) ?? error.localMessage?.key ?? error.kind,
        }
      : { kind: 'unexpected' }
  )
}

/** 把调用方 signal 与超时 signal 组合起来；旧 WebView 没有 AbortSignal.any 时手动转发，避免请求整体不可用。 */
const combineSignals = (signals: AbortSignal[]): AbortSignal => {
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any(signals)
  }
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

/**
 * 发起带超时的请求。
 * - 超时与调用方 signal 组合（AbortSignal.any）：调用方主动中止仍抛出原来的 AbortError（store 据此判为「已停止」），
 *   超时则抛 network 类 ApiError 并带 requestTimeout 文案，走可续写判定；
 * - fetch 返回响应头后立刻清除计时器：流式回答的正文接收不受 120 秒限制。
 */
export const request = async (url: string, init: RequestInit): Promise<Response> => {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const signal = init.signal ? combineSignals([init.signal, controller.signal]) : controller.signal
  let response: Response
  try {
    response = await fetch(url, { ...init, signal })
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    if (timedOut) {
      throw new ApiError('network', { key: 'requestTimeout' })
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', purpose === null ? await resizeUploadImage(file, signal) : file)
  const response = await request(`${ANTHROPIC_BASE_URL}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  await request(`${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  onRequest?: () => void
): AsyncGenerator<MessageStreamEvent> {
  diagnostics('chat_request')
  let response: Response
  try {
    const payload = JSON.stringify({ ...body, stream: true })
    onRequest?.()
    response = await request(ANTHROPIC_BASE_URL + '/messages', {
      method: 'POST',
      headers: {
        ...anthropicHeaders(apiKey, hasFile(body)),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: payload,
      signal,
    })
    if (!response.body || !response.headers.get('Content-Type')?.includes('text/event-stream')) {
      throw await readErrorResponse(response, 'protocol', 'Invalid event-stream response')
    }
  } catch (error) {
    if (!signal.aborted) {
      logApiError('chat_request_error', error)
    }
    throw error
  }
  try {
    for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
      let payload: unknown
      try {
        payload = JSON.parse(data)
      } catch {
        if (eventName.startsWith('content_block_') || eventName.startsWith('message_')) {
          throw new ApiError('protocol', 'Invalid response event JSON')
        }
        if (eventName !== 'error') {
          continue
        }
      }
      if (isErrorBody(payload)) {
        throw new ApiError(
          'stream',
          payload.error.message,
          response.status,
          safeApiType(payload.error.type)
        )
      }
      if (eventName === 'error') {
        throw new ApiError('stream', data)
      }
      const event = readMessageEvent(payload)
      if (!event) {
        continue
      }
      if (event.type === 'message_delta') {
        if (event.delta.stop_reason === 'tool_use') {
          throw new ApiError('protocol', { key: 'unexpectedToolResponse' })
        }
        if (event.usage) {
          diagnostics('chat_usage', usageForLog(event.usage))
        }
      }
      if (event.type === 'content_block_start') {
        const block = event.content_block
        const reason =
          block.type === 'web_search_tool_result'
            ? block.content.find((item) => item.type === 'web_search_tool_result_error')?.error_code
            : block.type === 'web_fetch_tool_result' &&
                block.content.type === 'web_fetch_tool_result_error'
              ? block.content.error_code
              : undefined
        if (
          reason &&
          (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result')
        ) {
          diagnostics('server_tool_error', {
            tool: block.kind === 'read_link' ? 'deepseek_read_url' : 'deepseek_web_search',
            tool_use_id: toolIdForLog(block.tool_use_id),
            reason: ['unavailable', 'url_not_allowed', 'url_not_accessible'].includes(reason)
              ? reason
              : 'tool_failure',
          })
        }
      }
      yield event
      if (event.type === 'message_stop') {
        return
      }
    }
  } catch (error) {
    // 调用方主动中止由 store 按「已停止」处理；其余读取失败是断网/连接中断，按 network 归类，
    // 让已收到的半截正文可以继续生成，而不是被当成协议错误。
    if (signal.aborted) {
      throw error
    }
    const failure =
      error instanceof ApiError
        ? error
        : new ApiError('network', error instanceof Error ? error.message : String(error))
    logApiError('chat_stream_error', failure)
    throw failure
  }
  diagnostics('chat_stream_error', { kind: 'interrupted', reason: 'Missing message_stop' })
  throw new ApiError('interrupted', '')
}
