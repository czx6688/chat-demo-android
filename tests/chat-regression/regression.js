import assert from 'node:assert/strict'
import { streamMessage } from '../../src/services/api/client.js'
import { readSessionFile } from '../../src/services/chat/history/schema.js'
import { toSessionFile } from '../../src/services/chat/history/toArchive.js'
import { toLocalSession } from '../../src/services/chat/history/toLocal.js'
import { createLatestReminder } from '../../src/services/chat/latestReminder.js'
import { rememberThinkingClock, thinkingForDisplay } from '../../src/services/chat/thinkingDisplay.js'
import { applyEvent, canContinueReply, settleReply, toRequestMessages } from '../../src/services/chat/reply.js'
import { buildReplyView } from '../../src/services/chat/view.js'

const usage = { input_tokens: 42, output_tokens: 9, cache_read_input_tokens: 64, cache_creation_input_tokens: 0 }

function fixture(blocks, stop = 'end_turn') {
  const frames = []
  const emit = (type, value = {}) => frames.push('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...value }) + '\r\n\r\n')
  emit('message_start', { message: { id: 'fixture', model: 'deepseek-flash' } })
  blocks.forEach(([content_block, deltas = []], index) => {
    emit('content_block_start', { index, content_block })
    deltas.forEach((delta) => emit('content_block_delta', { index, delta }))
    emit('content_block_stop', { index })
  })
  emit('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage })
  emit('message_stop')
  const bytes = new TextEncoder().encode(frames.join(''))
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 13) {
        controller.enqueue(bytes.slice(offset, offset + 13))
      }
      controller.close()
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
}

const user = (id, content, files = []) => ({ id, role: 'user', content, files, createdAt: 1 })
const serverTool = (kind, id) => ({
  type: 'server_tool_use', id, name: 'deepseek_web_search', kind,
  input: { action: 'search', queries: ['fixture'] }, caller: { type: 'direct' },
})
const result = (kind, id, failed) => ({
  type: 'web_search_tool_result', tool_use_id: id, kind,
  content: failed ? [{ type: 'web_search_tool_result_error', error_code: 'unavailable' }] : [{
    type: 'web_search_result', url: 'https://example.com/source', title: 'Fixture source',
    snippet: 'Fixture text', encrypted_content: 'fixture-token', site_name: null, site_icon: null, page_age: null,
  }],
})
const text = (value) => [{ type: 'text', text: value }]
const thinking = (value) => [{ type: 'thinking', thinking: '', signature: '' }, [
  { type: 'thinking_delta', thinking: value.slice(0, 2) },
  { type: 'thinking_delta', thinking: value.slice(2) },
  { type: 'signature_delta', signature: 'sig-' },
  { type: 'signature_delta', signature: 'fixture' },
]]

globalThis.regression = (async () => {
  const started = new Date('2026-11-28T09:31:17Z')
  const deviceText = '**核对**\n\n设备本地时间 2026-11-28 17:31（Asia/Shanghai）。下午5:31。对照班次是 08:50。'
  rememberThinkingClock('clock-mask-fixture', started, 'Asia/Shanghai')
  assert.equal(
    thinkingForDisplay(deviceText, 'clock-mask-fixture', started.getTime()),
    '**核对**\n\n设备本地时间 … …（…）。…。对照班次是 08:50。'
  )
  assert.equal(
    thinkingForDisplay('之前为 08:50，代码版本 117:310。', 'clock-mask-fixture', started.getTime()),
    '之前为 08:50，代码版本 117:310。'
  )
  assert.equal(
    thinkingForDisplay('2026年11月28日 5:31 PM, Etc/GMT+1', 'clock-mask-fixture', started.getTime()),
    '… …, Etc/GMT+1'
  )
  const marker = (time, locale = 'zh-CN') => createLatestReminder(
    { locale, location: null }, new Date(time), undefined, 'Asia/Tokyo'
  )
  const before = marker('2026-12-31T14:58:59Z')
  const after = marker('2026-12-31T15:02:05Z')
  assert.match(before, /^2026-12-31,星期四,设备本地时间 2026-12-31 23:58（Asia\/Tokyo）/)
  assert.match(after, /^2027-01-01,星期五,设备本地时间 2027-01-01 00:02（Asia\/Tokyo）/)
  assert.match(marker('2026-12-31T15:02:05Z', 'en-US'), /Friday,Device local time 2027-01-01 00:02 \(Asia\/Tokyo\)/)
  const requests = []
  const history = []
  async function step({ question, deep = false, search = false, blocks, mark = after, stop, prior = history }) {
    const tools = [{ type: 'deepseek_read_url', name: 'deepseek_read_url' }]
    if (search) tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
    const body = {
      model: 'deepseek-flash', system: globalThis.testSystemPrompt,
      messages: toRequestMessages(prior, question, undefined, mark),
      thinking: { type: deep ? 'enabled' : 'disabled' }, tools,
      safety_check: { level: globalThis.testSafetyLevel }, max_tokens: 64,
    }
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages')
      const posted = JSON.parse(init.body)
      assert.equal(posted.system, globalThis.testSystemPrompt)
      assert.equal(posted.thinking.type, deep ? 'enabled' : 'disabled')
      assert.deepEqual(posted.tools, tools)
      assert.equal(posted.safety_check.level, 'high')
      assert.deepEqual(posted.messages.at(-2), { role: 'latest_reminder', content: mark })
      requests.push(posted)
      return fixture(blocks, stop)
    }
    let reply = { id: 'a-' + question.id, role: 'assistant', parentId: question.id,
      createdAt: 2, status: 'pending', model: 'deepseek-flash', thinking: deep, search, prefix: true, blocks: [] }
    const indexes = new Map()
    for await (const event of streamMessage('fixture-key', body, new AbortController().signal)) {
      reply = applyEvent(reply, event, 10, indexes)
    }
    return settleReply(reply, 'done', 12)
  }
  const q = user('zh', '中文问题')
  const first = await step({ question: q, deep: true, blocks: [thinking('先核对信息。'), text('中文回答。')], mark: before })
  const second = await step({ question: q, deep: true, blocks: [thinking('先核对信息。'), text('中文回答。')] })
  assert.deepEqual(requests[0].messages.at(-1), requests[1].messages.at(-1))
  assert.equal(first.blocks[0].thinking, '先核对信息。')
  assert.equal(first.blocks[0].signature, 'sig-fixture')
  assert.deepEqual(second.usage, usage)
  history.push(q, first)
  const en = user('en', 'English question')
  const english = await step({ question: en, deep: true, blocks: [thinking('Check the facts.'), text('An answer.')] })
  assert.equal(english.blocks[0].thinking, 'Check the facts.')
  history.push(en, english)
  for (let i = 0; i < 20; i++) {
    const deep = i >= 10
    const kind = deep ? 'deep_search' : 'search'
    const id = 'srvtoolu_fixture_' + i
    const question = user('web-' + i, '查询测试 ' + i)
    const expected = [serverTool(kind, id), result(kind, id, i === 6)]
    const reply = await step({ question, deep, search: true, blocks: [
      ...(deep ? [thinking('查阅资料。')] : []),
      ...expected.map((block) => [block]),
      ...(deep ? [thinking('整理结果。')] : []), text('文字回复。'),
    ]})
    assert.deepEqual(reply.blocks.filter(({ type }) => type.includes('tool')), expected)
    if (i !== 6) assert.equal(buildReplyView(reply, false).searchResults.length, 1)
    assert.equal(canContinueReply(reply), false)
    history.push(question, reply)
  }
  const uploads = user('files', '请说明附件。', [
    { isImage: true, serverId: 'file-api-fixture-image' },
    { isImage: false, serverId: 'file-api-fixture-document' },
  ])
  const ordinary = await step({ question: uploads, blocks: [text('附件回答。')] })
  assert.equal(ordinary.blocks[0].text, '附件回答。')
  const final = requests.at(-1)
  assert.deepEqual(final.messages.at(-1).content.map(b => b.type), ['image', 'document', 'text'])
  const prior = final.messages.find(m => m.role === 'assistant' && m.content.some(b => b.tool_use_id === 'srvtoolu_fixture_19'))
  assert.deepEqual(prior.content.map(b => b.type), ['thinking', 'server_tool_use', 'web_search_tool_result', 'thinking', 'text'])
  assert.equal(prior.content[0].signature, 'sig-fixture')
  assert.ok(!('startedAt' in prior.content[0]))
  await assert.rejects(step({ question: q, blocks: [], stop: 'tool_use' }), { kind: 'protocol' })
  assert.equal((await step({ question: q, blocks: [text('恢复正常。')] })).status, 'done')

  const sourceSession = { id: 'fixture', title: 'Fixture', createdAt: 1, updatedAt: 2, messages: [q, first] }
  const wire = toSessionFile(sourceSession, () => null)
  const restored = toLocalSession(readSessionFile(wire)).session
  assert.equal(restored.messages[1].blocks[0].signature, 'sig-fixture')
  assert.equal(restored.messages[1].blocks[0].thinking, '先核对信息。')
  const original = { ...first, id: 'clock-mask-fixture', blocks: [
    { ...first.blocks[0], thinking: deviceText },
    { type: 'text', text: '2026-11-28 17:31（Asia/Shanghai）' },
  ] }
  const replayed = toRequestMessages([q, original], en, undefined, after)[1].content
  assert.equal(replayed[0].thinking, deviceText)
  assert.equal(replayed[0].signature, 'sig-fixture')
  assert.equal(replayed[1].text, '2026-11-28 17:31（Asia/Shanghai）')
  const refused = await step({
    question: q,
    deep: true,
    blocks: [thinking('Synthetic thinking'), text('Synthetic draft')],
    stop: 'refusal',
  })
  assert.equal(refused.stopReason, 'refusal')
  assert.equal(refused.blocks.length, 0)
  assert.equal(requests.length, 27)
  console.log('PASS clock, stable prompt, raw bilingual Thinking, citations, 20 search turns, attachments, recovery and ZIP Thinking signature')
})()
