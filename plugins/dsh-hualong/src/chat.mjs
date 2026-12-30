import { HualongError } from './core.mjs'

const EVENT_LIMIT = 1024 * 1024
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.length > 0
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (message, code = 'INVALID_RESPONSE', details) => new HualongError(message, code, details)

function assert(condition, message, code = 'INVALID_REQUEST') {
  if (!condition) throw failure(message, code)
}

function objectArguments(raw, code) {
  let value
  try { value = JSON.parse(raw) } catch { throw failure('工具参数必须是有效的 JSON 对象。', code) }
  assert(object(value), '工具参数必须是有效的 JSON 对象。', code)
}

function jsonCopy(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  assert(typeof value === 'object' && value !== null && !seen.has(value), '工具定义必须是可序列化的 JSON。')
  seen.add(value)
  const copy = Array.isArray(value) ? value.map(item => jsonCopy(item, seen)) : Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, jsonCopy(item, seen)]),
  )
  seen.delete(value)
  return copy
}

function parameter(descriptor, name) {
  const supported = descriptor?.supportedParameters ?? descriptor?.supported_parameters
    ?? descriptor?.metadata?.supported_parameters
  return Array.isArray(supported) ? supported.includes(name)
    : supported instanceof Set ? supported.has(name)
      : object(supported) && supported[name] === true
}

function reasoningEfforts(descriptor) {
  const efforts = descriptor?.reasoningEfforts ?? descriptor?.reasoning?.efforts
    ?? descriptor?.supported_reasoning_levels ?? descriptor?.metadata?.reasoning_efforts ?? []
  return Array.isArray(efforts) ? efforts.map(effort => typeof effort === 'string' ? effort : effort?.id) : []
}

/** Translate DSH history without changing its content or tool schemas. */
export function buildChatRequest(options, descriptor = {}) {
  try {
    assert(object(options) && nonempty(options.provider) && nonempty(options.model), '请求必须指定供应商和模型。')
    assert(Array.isArray(options.messages), '请求消息必须是 DSH 消息列表。')
    if (descriptor.id !== undefined) assert(descriptor.id === options.model, '模型与能力元数据不一致。')
    const messages = []
    if (options.system !== undefined) {
      assert(typeof options.system === 'string', '系统提示必须是文本。')
      if (options.system) messages.push({ role: 'system', content: options.system })
    }
    for (const message of options.messages) {
      assert(object(message) && ['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role), '不支持此消息角色。')
      assert(Array.isArray(message.content), '消息内容必须是 DSH 内容块列表。', 'UNSUPPORTED_CONTENT')
      const text = [], reasoning = [], calls = []
      for (const block of message.content) {
        assert(object(block), '不支持此消息内容。', 'UNSUPPORTED_CONTENT')
        switch (block.type) {
          case 'text':
            assert(typeof block.text === 'string', '文本内容格式不正确。', 'UNSUPPORTED_CONTENT')
            text.push(block.text)
            break
          case 'reasoning':
            assert(message.role === 'assistant' && typeof block.text === 'string', '不支持此推理内容。', 'UNSUPPORTED_CONTENT')
            if (message.source?.provider === options.provider && message.source?.model === options.model) reasoning.push(block.text)
            break
          case 'tool-call':
            assert(message.role === 'assistant' && nonempty(block.id) && nonempty(block.name) && typeof block.arguments === 'string', '历史工具调用格式不正确。')
            objectArguments(block.arguments, 'INVALID_REQUEST')
            calls.push({ id: block.id, type: 'function', function: { name: block.name, arguments: block.arguments } })
            break
          case 'tool-addition':
          case 'tool-removal':
            // DSH projects tool updates before the adapter receives this history.
            break
          default: throw failure('此对话包含当前文本适配器不支持的内容，请先由宿主转换。', 'UNSUPPORTED_CONTENT')
        }
      }
      const role = message.role === 'developer' ? 'system' : message.role
      if (role === 'system' && !text.join('')) continue
      const wire = { role, content: text.join('') }
      if (role === 'assistant') {
        if (calls.length) { wire.content = wire.content || null; wire.tool_calls = calls }
        if (reasoning.length) wire.reasoning_content = reasoning.join('')
      }
      if (role === 'tool') {
        assert(nonempty(message.toolCallId), '工具结果缺少调用标识。')
        wire.tool_call_id = message.toolCallId
      }
      messages.push(wire)
    }
    assert(messages.length > 0, '请求缺少可发送的消息。')
    const body = { model: options.model, messages, stream: true, stream_options: { include_usage: true } }
    if (options.tools !== undefined) {
      assert(Array.isArray(options.tools), '工具定义必须是列表。')
      if (options.tools.length) body.tools = options.tools.map(tool => {
        assert(object(tool) && nonempty(tool.name) && typeof tool.description === 'string' && object(tool.parameters), '工具定义格式不正确。')
        return { type: 'function', function: { name: tool.name, description: tool.description, parameters: jsonCopy(tool.parameters) } }
      })
    }
    if (options.temperature !== undefined && parameter(descriptor, 'temperature')) {
      assert(Number.isFinite(options.temperature) && options.temperature >= 0, '温度参数不正确。')
      body.temperature = options.temperature
    }
    const reportedParameters = descriptor?.supportedParameters ?? descriptor?.supported_parameters
      ?? descriptor?.metadata?.supported_parameters
    const hasReportedParameters = Array.isArray(reportedParameters) || reportedParameters instanceof Set || object(reportedParameters)
    const maxTokenField = parameter(descriptor, 'max_tokens') ? 'max_tokens'
      : parameter(descriptor, 'max_completion_tokens') ? 'max_completion_tokens'
        : hasReportedParameters ? undefined : 'max_tokens'
    if (options.maxTokens !== undefined && maxTokenField) {
      assert(Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0, '输出 Token 上限不正确。')
      body[maxTokenField] = options.maxTokens
    }
    if (options.stop !== undefined && parameter(descriptor, 'stop')) {
      assert(Array.isArray(options.stop) && options.stop.every(nonempty), '停止序列必须是非空文本组成的列表。')
      if (options.stop.length) body.stop = [...options.stop]
    }
    const effort = options.reasoningEffort ?? descriptor.reasoning?.defaultEffort
    if (effort !== undefined) {
      assert(nonempty(effort) && reasoningEfforts(descriptor).includes(effort), '当前模型未声明支持此推理强度。', 'UNSUPPORTED_REASONING_EFFORT')
      body.reasoning_effort = effort
    }
    return body
  } catch (error) {
    if (error instanceof HualongError) throw error
    throw failure('无法转换此对话请求。', 'INVALID_REQUEST')
  }
}

function tokenUsage(value) {
  assert(object(value) && counter(value.prompt_tokens) && counter(value.completion_tokens), '上游用量格式不正确。', 'INVALID_USAGE')
  const details = value.prompt_tokens_details
  if (details != null) assert(object(details), '上游用量格式不正确。', 'INVALID_USAGE')
  const cached = details?.cached_tokens ?? value.prompt_cache_hit_tokens
  if (cached !== undefined) {
    assert(counter(cached) && cached <= value.prompt_tokens, '上游缓存用量格式不正确。', 'INVALID_USAGE')
    if (details?.cached_tokens !== undefined && value.prompt_cache_hit_tokens !== undefined) {
      assert(cached === value.prompt_cache_hit_tokens, '上游缓存用量不一致。', 'INVALID_USAGE')
    }
  }
  const usage = { inputTokens: value.prompt_tokens - (cached ?? 0), outputTokens: value.completion_tokens }
  if (cached !== undefined) usage.cacheReadTokens = cached
  if (counter(value.total_tokens) && value.total_tokens === value.prompt_tokens + value.completion_tokens) usage.totalTokens = value.total_tokens
  const reasoning = value.completion_tokens_details?.reasoning_tokens
  if (reasoning !== undefined) {
    assert(counter(reasoning) && reasoning <= value.completion_tokens, '上游推理用量格式不正确。', 'INVALID_USAGE')
    usage.reasoningTokens = reasoning
  }
  return usage
}

/** Completion state shared by SSE and the JSON fallback. */
class Completion {
  blocks = []
  textBlocks = new Map()
  tools = new Map()
  ids = new Set()
  finishReason = undefined
  usage = undefined

  text(type, text, chunks) {
    if (text == null || text === '') return
    assert(typeof text === 'string', '上游返回了不支持的内容。', 'UNSUPPORTED_CONTENT')
    let block = this.textBlocks.get(type)
    if (!block) {
      block = { index: this.blocks.length, type, text: '' }
      this.blocks.push(block)
      this.textBlocks.set(type, block)
      chunks.push({ type: 'block-start', index: block.index, blockType: type })
    }
    block.text += text
    chunks.push({ type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: block.index, text })
  }

  tool(value, chunks) {
    assert(object(value) && counter(value.index), '上游工具索引不正确。', 'INVALID_TOOL_CALL')
    assert(value.type === undefined || value.type === 'function', '上游工具类型不受支持。', 'INVALID_TOOL_CALL')
    let tool = this.tools.get(value.index)
    if (!tool) {
      tool = { index: this.blocks.length, type: 'tool-call', id: undefined, name: '', arguments: '', sent: 0 }
      this.tools.set(value.index, tool)
      this.blocks.push(tool)
      chunks.push({ type: 'block-start', index: tool.index, blockType: 'tool-call' })
    }
    if (value.id !== undefined) {
      assert(nonempty(value.id) && (tool.id === undefined || tool.id === value.id), '上游工具标识不正确。', 'INVALID_TOOL_CALL')
      if (tool.id === undefined) {
        assert(!this.ids.has(value.id), '上游工具标识重复。', 'INVALID_TOOL_CALL')
        this.ids.add(value.id)
        tool.id = value.id
      }
    }
    const fn = value.function
    assert(fn === undefined || object(fn), '上游工具定义不正确。', 'INVALID_TOOL_CALL')
    if (fn?.name !== undefined) {
      assert(typeof fn.name === 'string', '上游工具名称不正确。', 'INVALID_TOOL_CALL')
      tool.name += fn.name
    }
    if (fn?.arguments !== undefined) {
      assert(typeof fn.arguments === 'string', '上游工具参数格式不正确。', 'INVALID_TOOL_CALL')
      tool.arguments += fn.arguments
    }
    if (tool.id && (tool.arguments.length > tool.sent || fn?.name !== undefined || value.id !== undefined)) {
      chunks.push({
        type: 'tool-call-delta', index: tool.index, id: tool.id,
        ...(tool.name ? { name: tool.name } : {}), argumentsDelta: tool.arguments.slice(tool.sent),
      })
      tool.sent = tool.arguments.length
    }
  }

  consume(frame, json = false) {
    assert(object(frame), '上游响应格式不正确。', 'INVALID_RESPONSE')
    if (frame.error != null) throw failure('上游返回了错误，请稍后重试。', 'UPSTREAM_ERROR')
    assert(Array.isArray(frame.choices) && frame.choices.length <= 1, '上游响应的候选格式不正确。', 'INVALID_RESPONSE')
    const chunks = []
    if (frame.usage != null) this.usage = tokenUsage(frame.usage)
    if (!frame.choices.length) {
      assert(!json && frame.usage != null, '上游返回了空的响应事件。', 'INVALID_RESPONSE')
      return chunks
    }
    const choice = frame.choices[0]
    assert(object(choice) && (choice.index === undefined || choice.index === 0), '上游响应的候选索引不正确。', 'INVALID_RESPONSE')
    const delta = json ? choice.message : choice.delta
    assert(object(delta), '上游响应缺少消息内容。', 'INVALID_RESPONSE')
    assert(delta.role === undefined || delta.role === 'assistant', '上游响应角色不正确。', 'INVALID_RESPONSE')
    for (const key of Object.keys(delta)) {
      assert(['role', 'content', 'reasoning_content', 'tool_calls', 'refusal'].includes(key) || delta[key] == null, '上游返回了不支持的内容。', 'UNSUPPORTED_CONTENT')
    }
    if (delta.refusal != null && delta.refusal !== '') throw failure('上游拒绝了此请求。', 'UPSTREAM_REFUSAL')
    for (const key of ['content', 'reasoning_content']) {
      assert(delta[key] == null || typeof delta[key] === 'string', '上游返回了不支持的内容。', 'UNSUPPORTED_CONTENT')
    }
    assert(delta.tool_calls == null || Array.isArray(delta.tool_calls), '上游工具列表格式不正确。', 'INVALID_TOOL_CALL')
    const hasContent = Boolean(delta.content || delta.reasoning_content || delta.tool_calls?.length)
    assert(this.finishReason === undefined || !hasContent, '上游在结束后继续返回了内容。', 'INVALID_RESPONSE')
    if (this.finishReason === undefined) {
      this.text('reasoning', delta.reasoning_content, chunks)
      this.text('text', delta.content, chunks)
      for (const [index, tool] of (delta.tool_calls ?? []).entries()) {
        this.tool(json && object(tool) ? { ...tool, index } : tool, chunks)
      }
    }
    if (choice.finish_reason != null) {
      const reason = choice.finish_reason
      if (reason === 'content_filter') throw failure('上游内容过滤终止了响应。', 'UPSTREAM_REFUSAL')
      assert(['stop', 'tool_calls', 'length'].includes(reason), '上游结束原因不受支持。', 'INVALID_RESPONSE')
      assert(this.finishReason === undefined || this.finishReason === reason, '上游结束原因不一致。', 'INVALID_RESPONSE')
      this.finishReason = reason
    }
    return chunks
  }

  finish() {
    if (this.finishReason === undefined && this.blocks.length === 0) throw failure('上游没有返回可用内容。', 'EMPTY_RESPONSE')
    assert(this.finishReason !== undefined, '上游响应在完成前中断。', 'STREAM_TRUNCATED')
    assert(this.blocks.length > 0, '上游没有返回可用内容。', 'EMPTY_RESPONSE')
    if (this.finishReason === 'tool_calls') assert(this.tools.size > 0, '上游缺少已声明的工具调用。', 'INVALID_TOOL_CALL')
    const chunks = []
    for (const block of this.blocks) {
      if (block.type === 'tool-call') {
        if (this.finishReason !== 'length') {
          assert(nonempty(block.id) && nonempty(block.name), '上游工具调用不完整。', 'INVALID_TOOL_CALL')
          objectArguments(block.arguments, 'INVALID_TOOL_CALL')
        }
        // The DSH assembler drops tool blocks on max-tokens, including open blocks.
        if (!block.id || !block.name) continue
        chunks.push({ type: 'block-end', index: block.index, block: { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments } })
      } else chunks.push({ type: 'block-end', index: block.index, block: { type: block.type, text: block.text } })
    }
    if (this.usage) chunks.push({ type: 'usage', usage: this.usage })
    chunks.push({ type: 'finish', reason: { kind: { stop: 'stop', tool_calls: 'tool-calls', length: 'max-tokens' }[this.finishReason] } })
    return chunks
  }
}

/** Byte framing preserves UTF-8 and CRLF split across arbitrary reads. */
class SseParser {
  line = []
  bytes = 0
  cr = false
  first = true
  data = []
  event = ''
  decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

  count() {
    if (++this.bytes > EVENT_LIMIT) throw failure('上游单个响应事件超过 1 MiB。', 'RESPONSE_TOO_LARGE')
  }

  endLine() {
    let line
    try { line = this.decoder.decode(Uint8Array.from(this.line)) } catch { throw failure('上游返回了无效的 UTF-8 内容。') }
    this.line = []
    if (this.first) { this.first = false; if (line.startsWith('\uFEFF')) line = line.slice(1) }
    if (!line) {
      const event = this.data.length || this.event === 'error' ? { data: this.data.join('\n'), event: this.event } : undefined
      this.data = []; this.event = ''; this.bytes = 0
      return event
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const key = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (key === 'data') this.data.push(value)
    if (key === 'event') this.event = value
  }

  *push(bytes) {
    for (const byte of bytes) {
      if (this.cr) {
        this.cr = false
        if (byte === 10) {
          this.count()
          const event = this.endLine()
          if (event) yield event
          continue
        }
        const event = this.endLine()
        if (event) yield event
      }
      this.count()
      if (byte === 13) this.cr = true
      else if (byte === 10) { const event = this.endLine(); if (event) yield event }
      else this.line.push(byte)
    }
  }

  *end() {
    if (this.cr) { this.cr = false; const event = this.endLine(); if (event) yield event }
    assert(this.line.length === 0 && this.data.length === 0 && !this.event, '上游响应事件在完成前中断。', 'STREAM_TRUNCATED')
  }
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { throw failure('上游返回了无效的 JSON 内容。') }
}

function retryDelay(headers) {
  const raw = headers.get('retry-after')
  if (!raw) return undefined
  if (/^\d+(?:\.\d+)?$/.test(raw.trim())) {
    const delay = Number(raw) * 1000
    return Number.isSafeInteger(delay) && delay >= 0 ? delay : undefined
  }
  const date = Date.parse(raw)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

/** Parse one response. Only the host owns transport retry policy. */
export async function* streamChatResponse(response, { signal, idleTimeoutMs = 300000 } = {}) {
  let reader, released = false, cancelled = false, interrupted
  const close = () => {
    if (!reader || released) return
    if (!cancelled) {
      cancelled = true
      try { Promise.resolve(reader.cancel()).catch(() => {}) } catch {}
    }
    try { reader.releaseLock(); released = true } catch {}
  }
  const check = () => {
    if (signal?.aborted) throw failure('请求已取消。', 'ABORTED')
    if (interrupted) throw interrupted
  }
  const abort = () => { interrupted = failure('请求已取消。', 'ABORTED'); close() }
  const read = async () => {
    check()
    let timer
    try {
      const result = await new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          interrupted = failure('上游响应等待超时。', 'STREAM_TIMEOUT')
          close()
          reject(interrupted)
        }, idleTimeoutMs)
        Promise.resolve(reader.read()).then(resolve, reject)
      })
      check()
      if (!result.done) assert(result.value instanceof Uint8Array, '上游响应不是字节流。', 'INVALID_RESPONSE')
      return result
    } finally { clearTimeout(timer) }
  }
  try {
    assert(Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 && idleTimeoutMs <= 2147483647, '响应等待时长不正确。')
    assert(response && typeof response.headers?.get === 'function', '上游未返回有效的 HTTP 响应。', 'INVALID_RESPONSE')
    if (response.body) reader = response.body.getReader()
    signal?.addEventListener('abort', abort, { once: true })
    check()
    if (!response.ok) {
      const status = response.status
      const delay = retryDelay(response.headers)
      throw failure('华龙上游请求失败，请检查凭据、额度或稍后重试。', 'HTTP_ERROR', {
        ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
        ...(delay === undefined ? {} : { providerRetryAfterMs: delay }),
      })
    }
    assert(reader, '上游没有返回响应内容。', 'EMPTY_RESPONSE')
    const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    assert(mime === 'text/event-stream' || mime === 'application/json', '上游响应类型不受支持。', 'INVALID_RESPONSE')
    const state = new Completion()
    if (mime === 'application/json') {
      const parts = []
      let size = 0
      for (;;) {
        const { done, value } = await read()
        if (done) break
        size += value.byteLength
        assert(size <= EVENT_LIMIT, '上游单个响应事件超过 1 MiB。', 'RESPONSE_TOO_LARGE')
        parts.push(value)
      }
      assert(size > 0, '上游没有返回响应内容。', 'EMPTY_RESPONSE')
      let text
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size)) } catch { throw failure('上游返回了无效的 UTF-8 内容。') }
      const chunks = state.consume(parseJson(text), true)
      const tail = state.finish()
      close()
      for (const chunk of [...chunks, ...tail]) { check(); yield chunk }
    } else {
      const parser = new SseParser()
      let done = false
      const consume = event => {
        if (event.event === 'error') throw failure('上游返回了错误，请稍后重试。', 'UPSTREAM_ERROR')
        if (event.data.trim() === '[DONE]') {
          assert(state.finishReason !== undefined, '上游在结束原因返回前中断。', 'STREAM_TRUNCATED')
          done = true
          return []
        }
        return state.consume(parseJson(event.data))
      }
      while (!done) {
        const result = await read()
        const events = result.done ? parser.end() : parser.push(result.value)
        for (const event of events) {
          check()
          for (const chunk of consume(event)) { check(); yield chunk }
          if (done) break
        }
        if (result.done) break
      }
      const tail = state.finish()
      close()
      for (const chunk of tail) { check(); yield chunk }
    }
  } catch (error) {
    if (signal?.aborted) throw failure('请求已取消。', 'ABORTED')
    if (interrupted) throw interrupted
    if (error instanceof HualongError) throw error
    throw failure('华龙响应读取失败，请稍后重试。', 'TRANSPORT')
  } finally {
    signal?.removeEventListener('abort', abort)
    close()
  }
}
