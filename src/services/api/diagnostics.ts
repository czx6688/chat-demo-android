const STORAGE_KEY = 'chat-demo:request-diagnostics'

// Record only fixed classifications, counters and recognised opaque protocol identifiers.
// Remote error strings can contain fragments of a request.
export function diagnostics(phase: string, detail: Record<string, unknown> = {}) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    const entries = Array.isArray(saved) ? saved.slice(-199) : []
    entries.push({ at: new Date().toISOString(), phase, ...detail })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Diagnostics must never affect a reply.
  }
}

export const toolIdForLog = (id: string) =>
  /^(?:toolu|srvtoolu)_[a-z0-9_-]{1,110}$/i.test(id) ? id : undefined

export const protocolErrorSummary = (message: string): string | undefined => {
  if (/unknown tool/i.test(message)) {
    return 'Unknown tool'
  }
  if (/thinking.*(?:missing|required)|(?:missing|requires).*thinking/i.test(message)) {
    return 'Missing required thinking content'
  }
  if (/tool_use_id|tool_result/i.test(message)) {
    return 'Invalid tool result or ID'
  }
  if (/invalid tool call|duplicate tool id|missing tool call/i.test(message)) {
    return 'Invalid or duplicate tool call'
  }
  if (/tools?:.*(?:declare|together)|tool_choice/i.test(message)) {
    return 'Invalid tool declaration'
  }
  if (/content exists risk/i.test(message)) {
    return 'Content review refused the request'
  }
  if (/file_id/i.test(message)) {
    return 'Invalid attachment reference'
  }
  if (/context.*(?:length|limit)/i.test(message)) {
    return 'Context length exceeded'
  }
  if (/invalid.*(?:json|content block|response)/i.test(message)) {
    return 'Invalid response format'
  }
  if (/timeout|timed out/i.test(message)) {
    return 'Request timed out'
  }
  if (/failed to fetch|networkerror|network request failed/i.test(message)) {
    return 'Network request failed'
  }
  return undefined
}

export const usageForLog = (usage: {
  input_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  output_tokens?: number
}) => {
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  return {
    input_tokens: number(usage.input_tokens),
    cache_read_input_tokens: number(usage.cache_read_input_tokens),
    cache_creation_input_tokens: number(usage.cache_creation_input_tokens),
    output_tokens: number(usage.output_tokens),
  }
}
