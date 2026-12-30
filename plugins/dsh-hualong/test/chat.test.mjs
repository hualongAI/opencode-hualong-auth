import test from 'node:test'
import assert from 'node:assert/strict'
import { buildChatRequest, streamChatResponse } from '../src/chat.mjs'
import { HualongError } from '../src/core.mjs'

const provider = 'dsh-hualong'
const model = 'fixture-chat-model'
const descriptor = { id: model, supported_parameters: ['temperature', 'max_tokens', 'stop'], supported_reasoning_levels: ['low', 'high'] }
const text = value => ({ type: 'text', text: value })
const message = (role, content, extra = {}) => ({ id: 'fixture-' + role, role, content, ...extra })
const options = (messages, extra = {}) => ({ provider, model, messages, ...extra })
const wire = (value, finish_reason = null) => ({ choices: [{ index: 0, delta: value, finish_reason }] })
const usage = { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22, prompt_tokens_details: { cached_tokens: 7 } }

function response(body, contentType = 'text/event-stream', status = 200, headers = {}) {
  return new Response(body, { status, headers: { 'content-type': contentType, ...headers } })
}

function sse(frames, { ending = '\r\n\r\n', multiline = false } = {}) {
  return frames.map(frame => {
    const value = typeof frame === 'string' ? frame : JSON.stringify(frame)
    const boundary = value.indexOf('[') + 1
    return multiline
      ? ': fixture heartbeat\r\nevent: message\r\ndata: ' + value.slice(0, boundary) + '\r\ndata: ' + value.slice(boundary) + ending
      : 'data: ' + value + ending
  }).join('')
}

async function collect(source) {
  const chunks = []
  for await (const chunk of source) chunks.push(chunk)
  return chunks
}

function streamFrom(bytes, widths) {
  let offset = 0, part = 0
  return new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) { controller.close(); return }
      const width = widths[part++ % widths.length]
      controller.enqueue(bytes.slice(offset, offset + width))
      offset += width
    },
  })
}

test('builds system, developer, user, assistant, and correlated tool messages', () => {
  const body = buildChatRequest(options([
    message('system', [text('session system')]),
    message('developer', [text('session developer')]),
    message('user', [text('first user')]),
    message('assistant', [text('answer'), { type: 'reasoning', text: 'same route thought' }], {
      source: { kind: 'model', provider, model },
    }),
    message('assistant', [{ type: 'tool-call', id: 'call-fixture', name: 'lookup', arguments: '{"q":"term"}' }]),
    message('tool', [text('found')], { toolCallId: 'call-fixture', source: { kind: 'tool', callId: 'call-fixture' } }),
    message('assistant', [text('done')], { source: { kind: 'model', provider: 'other', model } }),
  ], {
    system: 'one-shot system',
    tools: [{ name: 'lookup', description: 'Lookup fixture items.', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }],
    temperature: 0.2, maxTokens: 321, stop: ['<END>'], reasoningEffort: 'high',
  }), descriptor)
  assert.deepEqual(body, {
    model, stream: true, stream_options: { include_usage: true },
    messages: [
      { role: 'system', content: 'one-shot system' },
      { role: 'system', content: 'session system' },
      { role: 'system', content: 'session developer' },
      { role: 'user', content: 'first user' },
      { role: 'assistant', content: 'answer', reasoning_content: 'same route thought' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'lookup', arguments: '{"q":"term"}' } }] },
      { role: 'tool', content: 'found', tool_call_id: 'call-fixture' },
      { role: 'assistant', content: 'done' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: 'Lookup fixture items.', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } }],
    temperature: 0.2, max_tokens: 321, stop: ['<END>'], reasoning_effort: 'high',
  })
})

test('does not replay reasoning from another provider or model', () => {
  const result = buildChatRequest(options([
    message('assistant', [{ type: 'reasoning', text: 'foreign' }, text('visible')], { source: { kind: 'model', provider: 'elsewhere', model } }),
    message('assistant', [{ type: 'reasoning', text: 'other model' }], { source: { kind: 'model', provider, model: 'other-model' } }),
  ]), descriptor)
  assert.deepEqual(result.messages, [{ role: 'assistant', content: 'visible' }, { role: 'assistant', content: '' }])
})

test('uses the standard OpenAI Chat output limit when the catalog has no parameter list', () => {
  assert.deepEqual(buildChatRequest(options([message('user', [text('hello')])], { maxTokens: 7 }), { id: model }), {
    model, messages: [{ role: 'user', content: 'hello' }], stream: true, stream_options: { include_usage: true }, max_tokens: 7,
  })
})

test('omits request parameters an explicit model list does not declare and rejects unknown reasoning effort', () => {
  assert.deepEqual(buildChatRequest(options([message('user', [text('hello')])], { temperature: 0.3, maxTokens: 7, stop: ['x'] }), {
    id: model, supported_parameters: ['temperature', 'stop'],
  }), {
    model, messages: [{ role: 'user', content: 'hello' }], stream: true, stream_options: { include_usage: true },
    temperature: 0.3, stop: ['x'],
  })
  assert.throws(() => buildChatRequest(options([message('user', [text('hello')])], { reasoningEffort: 'medium' }), descriptor), {
    name: 'HualongError', code: 'UNSUPPORTED_REASONING_EFFORT',
  })
})

test('rejects images, unknown blocks, malformed tool arguments, and unsupported effort', () => {
  for (const block of [{ type: 'image', attachment: { id: 'fixture' } }, { type: 'unknown' }]) {
    assert.throws(() => buildChatRequest(options([message('user', [block])]), descriptor), { code: 'UNSUPPORTED_CONTENT' })
  }
  assert.throws(() => buildChatRequest(options([message('assistant', [{ type: 'tool-call', id: 'call', name: 'lookup', arguments: '[]' }])]), descriptor), { code: 'INVALID_REQUEST' })
  assert.throws(() => buildChatRequest(options([message('user', [text('hello')])], { reasoningEffort: 'bogus' }), descriptor), { code: 'UNSUPPORTED_REASONING_EFFORT' })
})

test('maps only model-declared temperature, token limit, and stop fields', () => {
  const result = buildChatRequest(options([message('user', [text('hello')])], { temperature: 0, maxTokens: 42, stop: ['stop'] }), {
    id: model, supported_parameters: ['temperature', 'max_completion_tokens', 'stop'],
  })
  assert.equal(result.temperature, 0)
  assert.equal(result.max_completion_tokens, 42)
  assert.deepEqual(result.stop, ['stop'])
})

test('parses byte-split UTF-8, CRLF, comments, multiline data, finish, and cached usage', async () => {
  const frames = [wire({ role: 'assistant', content: '华' }), wire({ content: '龙' }, 'stop'), { choices: [], usage }]
  const bytes = new TextEncoder().encode(sse(frames, { multiline: true }) + 'data: [DONE]\r\n\r\n')
  const chunks = await collect(streamChatResponse(response(streamFrom(bytes, [1, 2, 5, 3, 8, 13]))))
  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '华' },
    { type: 'text-delta', index: 0, text: '龙' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '华龙' } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, totalTokens: 22 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('interleaves multiple tool indexes and preserves raw argument fragments', async () => {
  const frames = [
    wire({ tool_calls: [
      { index: 4, id: 'call-four', type: 'function', function: { name: 'lo', arguments: '{"x":' } },
      { index: 9, id: 'call-nine', type: 'function', function: { name: 'other', arguments: '{"y":' } },
    ] }),
    wire({ tool_calls: [
      { index: 9, function: { arguments: '2}' } },
      { index: 4, function: { name: 'okup', arguments: '1}' } },
    ] }, 'tool_calls'),
  ]
  const chunks = await collect(streamChatResponse(response(sse([...frames, '[DONE]']))))
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-start'), [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
  ])
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end'), [
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-four', name: 'lookup', arguments: '{"x":1}' } },
    { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-nine', name: 'other', arguments: '{"y":2}' } },
  ])
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
})

test('leaves incomplete tool arguments for DSH max-tokens assembler to drop', async () => {
  const chunks = await collect(streamChatResponse(response(sse([
    wire({ tool_calls: [{ index: 0, id: 'call-cut', type: 'function', function: { name: 'lookup', arguments: '{"x":' } }] }, 'length'),
  ]))))
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'max-tokens' } })
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end'), [{
    type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-cut', name: 'lookup', arguments: '{"x":' },
  }])
})

test('accepts JSON fallback only after a complete valid response', async () => {
  const chunks = await collect(streamChatResponse(response(JSON.stringify({
    choices: [{ index: 0, message: { role: 'assistant', content: 'fixture answer' }, finish_reason: 'stop' }], usage,
  }), 'application/json')))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(chunks.find(chunk => chunk.type === 'usage').usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, totalTokens: 22 })
  await assert.rejects(collect(streamChatResponse(response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: 'missing finish' }, finish_reason: null }],
  }), 'application/json'))), { code: 'STREAM_TRUNCATED' })
})

test('normalizes valid cache counters, omits inconsistent totals, and rejects invalid usage', async () => {
  const chunks = await collect(streamChatResponse(response(sse([
    wire({ content: 'answer' }, 'stop'), { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 99, prompt_cache_hit_tokens: 2 } },
  ]))))
  assert.deepEqual(chunks.find(chunk => chunk.type === 'usage').usage, { inputTokens: 3, outputTokens: 3, cacheReadTokens: 2 })
  await assert.rejects(collect(streamChatResponse(response(sse([
    wire({ content: 'answer' }, 'stop'), { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, prompt_cache_hit_tokens: 7 } },
  ])))), { code: 'INVALID_USAGE' })
})

test('rejects HTML, malformed JSON, provider error frames, and raw provider text', async () => {
  await assert.rejects(collect(streamChatResponse(response('<html>private fixture body</html>', 'text/html'))), { code: 'INVALID_RESPONSE' })
  await assert.rejects(collect(streamChatResponse(response('data: {broken}\n\n'))), { code: 'INVALID_RESPONSE' })
  await assert.rejects(collect(streamChatResponse(response('event: error\ndata: credential=private-fixture\n\n'))), error => {
    assert.equal(error.code, 'UPSTREAM_ERROR')
    assert.doesNotMatch(error.message, /private-fixture|credential/)
    return true
  })
  await assert.rejects(collect(streamChatResponse(response(JSON.stringify({ error: { message: 'private fixture error' } }), 'application/json'))), { code: 'UPSTREAM_ERROR' })
})

test('rejects EOF truncation, empty streams, duplicate reasons, and content after finish', async () => {
  await assert.rejects(collect(streamChatResponse(response(''))), { code: 'EMPTY_RESPONSE' })
  for (const body of ['data: [DONE]\n\n', sse([wire({ content: 'missing delimiter' }, 'stop')]).slice(0, -2)]) {
    await assert.rejects(collect(streamChatResponse(response(body))), { code: 'STREAM_TRUNCATED' })
  }
  await assert.rejects(collect(streamChatResponse(response(sse([
    wire({ content: 'first' }, 'stop'), wire({ content: 'late' }),
  ])))), { code: 'INVALID_RESPONSE' })
  await assert.rejects(collect(streamChatResponse(response(sse([
    wire({ content: 'first' }, 'stop'), wire({}, 'tool_calls'),
  ])))), { code: 'INVALID_RESPONSE' })
})

test('rejects non-object or invalid tool arguments before a successful finish', async () => {
  for (const args of ['not-json', '[]', 'null']) {
    await assert.rejects(collect(streamChatResponse(response(sse([
      wire({ tool_calls: [{ index: 0, id: 'call-bad', function: { name: 'lookup', arguments: args } }] }, 'tool_calls'),
    ])))), { code: 'INVALID_TOOL_CALL' })
  }
})

test('surfaces status and retry delay without exposing provider body text', async () => {
  await assert.rejects(collect(streamChatResponse(response('private upstream body', 'text/plain', 429, { 'retry-after': '1.5' }))), error => {
    assert.ok(error instanceof HualongError)
    assert.equal(error.code, 'HTTP_ERROR')
    assert.equal(error.status, 429)
    assert.equal(error.providerRetryAfterMs, 1500)
    assert.doesNotMatch(error.message, /private upstream body/)
    return true
  })
})

test('cancels an active reader immediately and releases its lock', async () => {
  let cancelled = 0
  const body = new ReadableStream({ pull() {}, cancel() { cancelled++ } })
  const controller = new AbortController()
  const iterator = streamChatResponse(response(body), { signal: controller.signal })
  const pending = iterator.next()
  controller.abort()
  await assert.rejects(pending, { code: 'ABORTED' })
  assert.equal(cancelled, 1)
  assert.equal(body.locked, false)
})

test('times out idle reads, cancels the reader, and releases its lock', async () => {
  let cancelled = 0
  const body = new ReadableStream({ pull() {}, cancel() { cancelled++ } })
  await assert.rejects(collect(streamChatResponse(response(body), { idleTimeoutMs: 10 })), { code: 'STREAM_TIMEOUT' })
  assert.equal(cancelled, 1)
  assert.equal(body.locked, false)
})

test('enforces the one-megabyte response event bound', async () => {
  const oversized = 'data: ' + 'x'.repeat(1024 * 1024) + '\n\n'
  await assert.rejects(collect(streamChatResponse(response(oversized))), { code: 'RESPONSE_TOO_LARGE' })
})
