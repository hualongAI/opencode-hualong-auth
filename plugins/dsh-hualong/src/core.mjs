export const PROVIDER_ID = 'hualong-ai'
export const API_BASE = 'https://api.hualong-ai.com/v1'
export const KEY_REF = 'HUALONG_API_KEY'

const READ_PATHS = new Set(['/models', '/models?format=codex', '/image-models', '/video-models'])
const ERROR_BYTES = 16 * 1024
const ERROR_TIMEOUT_MS = 2000
const CATALOG_BYTES = 8 * 1024 * 1024
const MESSAGES = {
  AUTH: '华龙算力鉴权失败，请检查 API Key 和访问权限。',
  QUOTA: '华龙算力余额或额度不足，请检查账户用量。',
  RATE_LIMIT: '华龙算力请求受到限流，请稍后重试。',
  SERVER: '华龙算力服务暂时不可用，请稍后重试。',
  TRANSPORT: '无法安全连接华龙算力，请检查网络后重试。',
  TIMEOUT: '华龙算力请求超时，请稍后重试。',
  INVALID_REQUEST: '华龙算力请求参数无效。',
  INVALID_RESPONSE: '华龙算力返回的数据格式异常，请稍后重试。',
  DISCOVERY_FAILED: '无法可靠确认华龙算力文本模型目录，请稍后刷新。',
}

export class HualongError extends Error {
  constructor(message, code, { status, providerRetryAfterMs } = {}) {
    super(message)
    this.name = 'HualongError'
    this.code = code
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.status = status
    if (Number.isSafeInteger(providerRetryAfterMs) && providerRetryAfterMs > 0) {
      this.providerRetryAfterMs = providerRetryAfterMs
    }
  }
}

const failure = (code, options) => new HualongError(MESSAGES[code], code, options)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0

export function normalizeApiKey(raw) {
  if (typeof raw !== 'string' || [...raw].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw failure('AUTH')
  const key = raw.trim()
  if (!key || [...key].some(c => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126) || /^Bearer$/i.test(key)) throw failure('AUTH')
  return key
}

function checkAbort(signal) {
  if (!signal?.aborted) return
  if (signal.reason?.name === 'TimeoutError') throw failure('TIMEOUT')
  // Never propagate a caller-supplied abort reason, which may contain credentials.
  throw new DOMException('华龙算力请求已取消。', 'AbortError')
}

function cancelBody(value) {
  try { Promise.resolve(value?.body?.cancel()).catch(() => {}) } catch {}
}

function abortable(promise, signal, lateValue) {
  if (!signal) return Promise.resolve(promise)
  return new Promise((resolve, reject) => {
    let aborted = false
    const onAbort = () => {
      aborted = true
      signal.removeEventListener('abort', onAbort)
      try { checkAbort(signal) } catch (error) { reject(error) }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', onAbort)
      if (aborted) lateValue?.(value)
      else resolve(value)
    }, () => {
      signal.removeEventListener('abort', onAbort)
      reject(failure('TRANSPORT'))
    })
    if (signal.aborted) onAbort()
  })
}

function deadline(signal, timeoutMs) {
  checkAbort(signal)
  if (!positive(timeoutMs) || timeoutMs > 2 ** 31 - 1) throw failure('INVALID_REQUEST')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs)
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    dispose: () => clearTimeout(timer),
  }
}

async function limitedText(response, limit, signal) {
  if (!response.body) return { text: '', truncated: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let remaining = limit
  let result = ''
  let finished = false
  try {
    while (remaining > 0) {
      checkAbort(signal)
      const { done, value } = await abortable(reader.read(), signal)
      if (done) { finished = true; break }
      if (!(value instanceof Uint8Array)) throw failure('INVALID_RESPONSE')
      const size = Math.min(remaining, value.byteLength)
      result += decoder.decode(value.subarray(0, size), { stream: true })
      remaining -= size
      if (size < value.byteLength) return { text: result, truncated: true }
    }
    result += decoder.decode()
    return { text: result, truncated: !finished && remaining === 0 }
  } finally {
    if (!finished) {
      try { Promise.resolve(reader.cancel()).catch(() => {}) } catch {}
    }
    try { reader.releaseLock() } catch {}
  }
}

function retryAfter(response) {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) return undefined
  const milliseconds = /^[0-9]+([.][0-9]+)?$/.test(value)
    ? Math.ceil(Number(value) * 1000)
    : /^[A-Za-z]{3},/.test(value) ? Math.max(0, Date.parse(value) - Date.now()) : NaN
  return Number.isSafeInteger(milliseconds) && milliseconds > 0 ? milliseconds : undefined
}

const QUOTA_CODES = new Set([
  'INSUFFICIENT_BALANCE', 'INSUFFICIENT_QUOTA', 'API_KEY_QUOTA_EXHAUSTED',
  'USAGE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED', 'SUBSCRIPTION_QUOTA_EXCEEDED', 'BILLING_HARD_LIMIT_REACHED',
])
const CHAT_PARAMETERS = new Set(['temperature', 'max_tokens', 'max_completion_tokens', 'stop'])

async function httpFailure(response, signal) {
  const options = { status: response.status, providerRetryAfterMs: retryAfter(response) }
  let quota = false
  const scope = deadline(signal, ERROR_TIMEOUT_MS)
  try {
    const body = await limitedText(response, ERROR_BYTES, scope.signal)
    // Inspect only machine codes. Messages, HTML and parse errors are never exposed.
    const data = JSON.parse(body.text)
    const codes = [data?.code, data?.type, data?.error?.code, data?.error?.type]
    quota = codes.some(code => typeof code === 'string' && QUOTA_CODES.has(code.toUpperCase()))
  } catch {
    checkAbort(signal)
  } finally { scope.dispose() }
  checkAbort(signal)
  const status = response.status
  const code = status === 401 ? 'AUTH'
    : status >= 500 ? 'SERVER'
      : status === 402 || (quota && [400, 403, 429].includes(status)) ? 'QUOTA'
        : status === 403 ? 'AUTH'
          : status === 429 ? 'RATE_LIMIT'
            : status === 408 ? 'TIMEOUT'
              : status >= 300 && status < 400 ? 'TRANSPORT' : 'INVALID_REQUEST'
  return failure(code, options)
}

function requestHeaders(attribution, key, accept) {
  let headers
  try { headers = new Headers(attribution) } catch { throw failure('INVALID_REQUEST') }
  for (const [name, value] of [...headers]) {
    if (/^(?:authorization|proxy-.*|cookie2?|set-cookie|host|content-length|connection|transfer-encoding|forwarded|x-forwarded-.*|x-api-key|api-key|x-goog-api-key)$/i.test(name)) {
      headers.delete(name)
    } else if (value.includes(key)) {
      throw failure('INVALID_REQUEST')
    }
  }
  headers.set('authorization', 'Bearer ' + key)
  headers.set('accept', accept)
  return headers
}

export function createHualongClient({ apiKey, fetchImpl = globalThis.fetch, headers = {} } = {}) {
  const key = normalizeApiKey(apiKey)
  if (typeof fetchImpl !== 'function') throw failure('INVALID_REQUEST')
  // Attribution is supplied internally at construction. Per-call headers are unsupported.
  const attribution = requestHeaders(headers, key, 'application/json')

  async function request(path, options, signal) {
    checkAbort(signal)
    let response
    try {
      response = await abortable(fetchImpl(API_BASE + path, {
        ...options, signal, redirect: 'error', credentials: 'omit',
      }), signal, cancelBody)
    } catch (error) {
      checkAbort(signal)
      if (error?.name === 'TimeoutError') throw failure('TIMEOUT')
      throw failure('TRANSPORT')
    }
    try { checkAbort(signal) } catch (error) { cancelBody(response); throw error }
    if (!response || typeof response.status !== 'number' || !response.headers?.get || typeof response.ok !== 'boolean') {
      cancelBody(response)
      throw failure('INVALID_RESPONSE')
    }
    // redirect:error is mandatory even when a custom fetch implementation is injected.
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      cancelBody(response)
      throw failure('TRANSPORT', { status: response.status })
    }
    if (!response.ok) throw await httpFailure(response, signal)
    return response
  }

  return {
    async read(path, { signal, timeoutMs = 10000 } = {}) {
      checkAbort(signal)
      if (!READ_PATHS.has(path)) throw failure('INVALID_REQUEST')
      const scope = deadline(signal, timeoutMs)
      try {
        const response = await request(path, { method: 'GET', headers: new Headers(attribution) }, scope.signal)
        if ((response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'text/html') {
          cancelBody(response)
          throw failure('INVALID_RESPONSE')
        }
        const body = await limitedText(response, CATALOG_BYTES, scope.signal)
        checkAbort(scope.signal)
        let value
        try { value = JSON.parse(body.text) } catch { throw failure('INVALID_RESPONSE') }
        if (body.truncated || !object(value)) throw failure('INVALID_RESPONSE')
        return value
      } catch (error) {
        checkAbort(scope.signal)
        if (error instanceof HualongError) throw error
        throw failure('INVALID_RESPONSE')
      } finally { scope.dispose() }
    },
    async chat(body, { signal } = {}) {
      checkAbort(signal)
      let serialized
      try {
        serialized = typeof body === 'string' ? body : JSON.stringify(body)
        if (!object(JSON.parse(serialized))) throw failure('INVALID_REQUEST')
      } catch { throw failure('INVALID_REQUEST') }
      const outgoing = new Headers(attribution)
      outgoing.set('accept', 'application/json, text/event-stream')
      outgoing.set('content-type', 'application/json')
      const response = await request('/chat/completions', { method: 'POST', headers: outgoing, body: serialized }, signal)
      const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (mime !== 'text/event-stream' && mime !== 'application/json' && !(mime.startsWith('application/') && mime.endsWith('+json'))) {
        cancelBody(response)
        throw failure('INVALID_RESPONSE')
      }
      return response
    },
  }
}

function identifier(value) {
  return typeof value === 'string' && value.trim() && !['__proto__', 'constructor', 'prototype'].includes(value.trim()) && ![...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || '<>*'.includes(c))
    ? value.trim() : undefined
}

function references(row, field) {
  // Public media responses use data[].id. Optional explicit aliases are links,
  // never guessed from display names, prefixes or similarity.
  const refs = [row[field], row.alias, row.canonical_id, row.canonical_model, row.upstream_model, row.model]
  refs.push(...(Array.isArray(row.aliases) ? row.aliases : []))
  return [...new Set(refs.map(identifier).filter(Boolean))]
}

function catalog(value, field, idField) {
  if (!object(value) || !Array.isArray(value[field])) throw failure('DISCOVERY_FAILED')
  return value[field].filter(row => object(row) && identifier(row[idField])).map(row => {
    return { row, id: identifier(row[idField]), refs: references(row, idField) }
  })
}

function textEvidence(row) {
  // Input declarations alone do not prove text output for image/video generators.
  const input = row.input_modalities
  const output = row.output_modalities
  if (Array.isArray(output)) return output.includes('text') && (!Array.isArray(input) || input.includes('text'))
  return row.capabilities?.output?.text === true && row.capabilities?.input?.text !== false
}

function nonTextOutput(row) {
  return Array.isArray(row.output_modalities) && row.output_modalities.length > 0 && !row.output_modalities.includes('text')
}

export async function discoverModels(client, { signal } = {}) {
  checkAbort(signal)
  if (typeof client?.read !== 'function') throw failure('DISCOVERY_FAILED')
  let primary
  try { primary = catalog(await client.read('/models', { signal }), 'data', 'id') } catch (error) {
    checkAbort(signal)
    if (error?.name === 'AbortError') throw new DOMException('华龙算力请求已取消。', 'AbortError')
    if (error instanceof HualongError && error.code !== 'INVALID_RESPONSE') throw error
    throw failure('DISCOVERY_FAILED')
  }
  checkAbort(signal)
  if (!primary.length) return []
  const paths = ['/models?format=codex', '/image-models', '/video-models']
  const extra = await Promise.all(paths.map(async (path, index) => {
    try {
      const value = await client.read(path, { signal, timeoutMs: 5000 })
      checkAbort(signal)
      return { ok: true, entries: catalog(value, index === 0 ? 'models' : 'data', index === 0 ? 'slug' : 'id') }
    } catch (error) {
      checkAbort(signal)
      if (error?.name === 'AbortError') throw new DOMException('华龙算力请求已取消。', 'AbortError')
      if (error instanceof HualongError && error.code === 'AUTH') throw error
      return { ok: false, entries: [] }
    }
  }))
  checkAbort(signal)

  // Union explicit identity links so transitive aliases of a media ID are excluded.
  const parents = new Map()
  const root = id => {
    if (!parents.has(id)) parents.set(id, id)
    let current = id
    while (parents.get(current) !== current) current = parents.get(current)
    while (parents.get(id) !== id) { const next = parents.get(id); parents.set(id, current); id = next }
    return current
  }
  const all = [...primary, ...extra.flatMap(result => result.entries)]
  for (const entry of all) for (const ref of entry.refs) parents.set(root(ref), root(entry.id))
  const media = new Set(extra.slice(1).flatMap(result => result.entries).map(entry => root(entry.id)))
  for (const entry of all) if (nonTextOutput(entry.row)) media.add(root(entry.id))
  const descriptors = new Map(extra[0].entries.map(entry => [entry.id, entry.row]))
  const mediaComplete = extra.slice(1).every(result => result.ok)
  const seen = new Set()
  const models = []
  let uncertain = false
  for (const { row, id } of primary) {
    if (seen.has(id)) continue
    seen.add(id)
    if (id === 'jev-latest') continue
    if (media.has(root(id))) continue
    const descriptor = descriptors.get(id) ?? {}
    // Codex only describes the current group. Missing Codex entries never narrow
    // a multi-group key's primary list. A missing media catalog needs explicit
    // text-output evidence, since input text alone also describes media models.
    if (!mediaComplete && !textEvidence(row) && !textEvidence(descriptor)) { uncertain = true; continue }
    const model = { id, name: id, inputModalities: ['text'] }
    const name = [row.display_name, row.name, descriptor.display_name].find(value => typeof value === 'string' && value.trim() && ![...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || '<>'.includes(c)))
    if (name) model.name = name.trim()
    const context = descriptor.context_window ?? row.context_window
    const output = descriptor.max_output_tokens ?? row.max_output_tokens
    if (positive(context)) model.contextWindow = context
    if (positive(output)) model.maxTokens = output
    const supported = descriptor.supported_parameters ?? row.supported_parameters
    if (Array.isArray(supported)) {
      const parameters = [...new Set(supported.filter(value => typeof value === 'string' && CHAT_PARAMETERS.has(value)))]
      if (parameters.length) model.supportedParameters = parameters
    }
    const levels = descriptor.supported_reasoning_levels ?? row.supported_reasoning_levels ?? row.reasoningEfforts
    if (Array.isArray(levels)) {
      const efforts = [...new Set(levels.map(value => typeof value === 'string' ? value : value?.effort ?? value?.value)
        .filter(value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)))]
      if (efforts.length) model.reasoningEfforts = efforts
    }
    models.push(model)
  }
  if (uncertain && !models.length) throw failure('DISCOVERY_FAILED')
  return models
}
