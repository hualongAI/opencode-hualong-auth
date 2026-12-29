import { discoverModels, modelList, CHAT } from './models.mjs'
import { usageCard, usagePath } from './usage.mjs'
import { errorResponse, httpError, networkError } from './errors.mjs'

const ID = 'hualong-ai'
const SITE = 'https://api.hualong-ai.com'
const BASE = SITE + '/v1'
const ENDPOINTS = new Set([
  '/v1/chat/completions', '/v1/responses', '/v1/responses/compact',
  '/v1/responses/input_tokens', '/v1/messages', '/v1/messages/count_tokens',
  '/v1/embeddings',
])

function validateKey(value) {
  if (typeof value !== 'string' || !value.trim()) return '请填写华龙算力 API Key。'
  if (value.trim().length > 128) return '密钥过长，请检查是否粘贴了其他内容。'
  if (/[\r\n]/.test(value) || /[^\x21-\x7e]/.test(value.trim()) || /^Bearer$/i.test(value.trim())) {
    return '请只粘贴密钥本身，去掉 Bearer、空格和换行。'
  }
}

function apiKey(auth) {
  const key = auth?.type === 'api' && auth.key
  const problem = validateKey(key)
  if (problem) throw Object.assign(new Error(problem), { signIn: 'expired' })
  return key.trim()
}

// Keep each key in its own loader. Never redirect a signed request to another host.
function gatewayFetch(key) {
  return async (input, init = {}) => {
    const request = input instanceof Request ? input : undefined
    const url = new URL(request?.url ?? input)
    const method = init.method ?? request?.method ?? 'POST'
    if (url.origin !== SITE || url.username || url.password || method !== 'POST' || !ENDPOINTS.has(url.pathname)) {
      throw new Error('仅支持华龙算力的模型接口。')
    }
    for (const param of [...url.searchParams.keys()]) {
      if (param !== 'beta') url.searchParams.delete(param)
    }
    const headers = new Headers(init.headers ?? request?.headers)
    for (const name of [...headers.keys()]) {
      if (/^(?:x-magpie-|x-forwarded-|proxy-|cookie$|host$|x-api-key$|api-key$|x-goog-api-key$|content-length$)/i.test(name)) {
        headers.delete(name)
      }
    }
    headers.set('authorization', 'Bearer ' + key)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    const signal = init.signal ?? request?.signal
    signal?.throwIfAborted()
    let response
    try {
      response = await fetch(url.href, {
        ...init, method, headers, body: init.body ?? request?.body,
        signal, redirect: 'error', credentials: 'omit',
        ...(request?.body ? { duplex: 'half' } : {}),
      })
    } catch (err) {
      throw networkError(signal, err?.name === 'TimeoutError')
    }
    // A proxy can return a challenge page with HTTP 200 instead of model data.
    if ((response.ok && /^text\/html\b/i.test(response.headers.get('content-type'))) || response.status === 304) {
      response.body?.cancel().catch(() => {})
      response = new Response(null, { status: 502 })
    }
    // Never buffer or rewrite successful model responses, especially SSE.
    if (response.ok) return response
    return errorResponse(response, url.pathname.startsWith('/v1/messages'), signal)
  }
}

function reader(auth, signal) {
  const key = apiKey(auth)
  return async (path, timeout = 10000) => {
    signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(timeout)
    let response, body
    try {
      response = await fetch(BASE + path, {
        headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
        redirect: 'error', credentials: 'omit',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      })
      if (response.ok) body = await response.json()
    } catch (err) {
      signal?.throwIfAborted()
      if (err instanceof SyntaxError && !deadline.aborted) throw new Error('华龙算力返回的数据格式异常，请稍后重试。')
      throw networkError(signal, deadline.aborted || err?.name === 'TimeoutError')
    }
    signal?.throwIfAborted()
    if (!response.ok) throw await httpError(response, signal)
    if (!body || typeof body !== 'object') throw new Error('华龙算力返回的数据格式异常，请稍后重试。')
    return body
  }
}

const login = {
  type: 'api', label: '华龙算力 API Key',
  prompts: [{
    type: 'password', key: 'apiKey', message: '华龙算力 API Key',
    placeholder: '粘贴在华龙算力创建的密钥', validate: validateKey,
  }],
  async authorize(inputs, { signal } = {}) {
    signal?.throwIfAborted()
    const key = inputs?.apiKey
    const problem = validateKey(key)
    if (problem) return { type: 'failed', error: problem }
    try {
      await modelList(reader({ type: 'api', key }, signal))
    } catch (err) {
      signal?.throwIfAborted()
      if (!err.billingOnly) return { type: 'failed', error: err.message }
    }
    return { type: 'success', key: key.trim() }
  },
}

export const HualongAuthPlugin = async () => ({
  async config(cfg) {
    cfg.provider ??= {}
    cfg.provider[ID] ??= {
      name: '华龙算力', website: SITE, api: BASE, npm: CHAT,
      passthrough: true, models: {},
    }
  },
  auth: {
    provider: ID,
    keysUrl: SITE + '/keys',
    methods: [login],
    async loader(getAuth) {
      const auth = await getAuth()
      if (!auth) return {}
      return { baseURL: BASE, fetch: gatewayFetch(apiKey(auth)) }
    },
    async usage(getAuth, _provider, { signal } = {}) {
      const auth = await getAuth()
      try {
        const read = reader(auth, signal)
        return usageCard(await read(usagePath()))
      } catch (err) {
        signal?.throwIfAborted()
        return { windows: [], error: err.message, signIn: err.signIn ?? 'kept' }
      }
    },
  },
  provider: {
    id: ID,
    async models(provider, { auth, signal, local } = {}) {
      if (!auth || local) return provider.models
      return discoverModels(reader(auth, signal), BASE, signal)
    },
  },
})
