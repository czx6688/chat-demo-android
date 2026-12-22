import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
} from '../api/types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    serverId
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock => {
  switch (block.type) {
    case 'text':
      return { ...block }
    case 'thinking':
      return {
        ...block,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      const block = toReplyBlock(event.content_block, now)
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 断网/流中断的错误回复是否还能接着写：
 * 已收到非空正文、允许作为续写前缀，且没有安全拒绝、客户端工具、服务端工具块。
 * 这类回复保留半截文本，联网后可手动或自动续写。
 */
export const isResumableReply = (reply: AssistantMessage): boolean =>
  reply.status === 'error' &&
  (reply.error?.kind === 'network' || reply.error?.kind === 'interrupted') &&
  reply.prefix &&
  reply.stopReason !== 'refusal' &&
  reply.stopReason !== 'tool_use' &&
  !reply.blocks.some(
    (block) =>
      block.type === 'server_tool_use' ||
      block.type === 'web_search_tool_result' ||
      block.type === 'web_fetch_tool_result'
  ) &&
  getReplyText(reply).trim() !== ''

/**
 * 只有正常达到输出上限、被停止，或断网中断后保留半截正文的回复可续写。
 * 末条限制由调用方判断，拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' && reply.stopReason === 'max_tokens') ||
    isResumableReply(reply)
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  message.blocks.some((block) => block.type === 'text' && block.text !== '')

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = ({ content, files }: UserMessage): Extract<MessageParam, { role: 'user' }> => {
  const blocks = toFileBlocks(files)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/** 回传原始块顺序。旧 ZIP 重建的搜索结果无原始加密数据，仍可在历史界面查看。 */
const toAssistantParam = ({
  blocks,
}: AssistantMessage): { role: 'assistant'; content: AssistantBlockParam[] } => {
  // 普通纯文字轮次已经是接口格式，不再为每一轮分配工具索引和内容副本。
  if (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].isTemplate === undefined) {
    return { role: 'assistant', content: [blocks[0]] }
  }
  const matched = new Map(
    blocks.flatMap((block) =>
      block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result'
        ? [[block.tool_use_id, block] as const]
        : []
    )
  )
  const replayed = new Set(
    blocks.flatMap((block) => {
      if (block.type !== 'server_tool_use') {
        return []
      }
      const result = matched.get(block.id)
      if (!result || result.kind !== block.kind) {
        return []
      }
      if (
        block.id.startsWith('history-') &&
        (result.type !== 'web_fetch_tool_result' ||
          result.kind !== 'read_link' ||
          !result.signature)
      ) {
        return []
      }
      return [block.id]
    })
  )
  return {
    role: 'assistant',
    content: blocks.flatMap((block): AssistantBlockParam[] => {
      switch (block.type) {
        case 'thinking': {
          const wire = { ...block }
          delete wire.startedAt
          delete wire.endedAt
          delete wire.elapsedSeconds
          return [wire]
        }
        case 'text': {
          if (block.isTemplate) {
            return []
          }
          const wire = { ...block }
          delete wire.isTemplate
          return [wire]
        }
        case 'server_tool_use':
          return replayed.has(block.id) ? [block] : []
        case 'web_search_tool_result':
        case 'web_fetch_tool_result':
          return replayed.has(block.tool_use_id) && matched.get(block.tool_use_id) === block
            ? [block]
            : []
      }
    }),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  latestReminder?: string
): MessageParam[] => {
  const messages: MessageParam[] = []
  for (const [user, reply] of getContextRounds(history)) {
    if (!user.content && toFileBlocks(user.files).length === 0) {
      continue
    }
    messages.push(toUserParam(user))
    messages.push(toAssistantParam(reply))
  }
  if (latestReminder) {
    messages.push({ role: 'latest_reminder', content: latestReminder })
  }
  messages.push(toUserParam(question))
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) ||
          (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
