import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  API_BASE,
  HualongError,
  KEY_REF,
  PROVIDER_ID,
  createHualongClient,
  discoverModels,
  normalizeApiKey,
} from '../src/core.mjs'

const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers })
const successfulCatalog = new Map([
  ['/models?format=codex', { models: [] }],
  ['/image-models', { data: [] }],
  ['/video-models', { data: [] }],
])
const clientFor = (primary, extras = successfulCatalog, options = {}) => createHualongClient({
  apiKey: 'test-key',
  ...options,
  fetchImpl: options.fetchImpl ?? (async url => {
    const path = String(url).slice(API_BASE.length)
    if (path === '/models') return json({ data: primary })
    if (!extras.has(path)) return json({ error: 'fixture missing' }, 404)
    return json(extras.get(path))
  }),
})

test('exports stable constants, normalizes keys and uses the shared error constructor', () => {
  assert.equal(PROVIDER_ID, 'hualong-ai')
  assert.equal(API_BASE, 'https://api.hualong-ai.com/v1')
  assert.equal(KEY_REF, 'HUALONG_API_KEY')
  assert.equal(normalizeApiKey('  fixture-key  '), 'fixture-key')
  for (const value of ['', 'Bearer fixture', 'Bearer', 'fixture\nkey', '密钥']) {
    assert.throws(() => normalizeApiKey(value), error => error instanceof HualongError && error.code === 'AUTH')
  }
  const error = new HualongError('safe', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 1500 })
  assert.equal(error.status, 429)
  assert.equal(error.providerRetryAfterMs, 1500)
  assert.equal(new HualongError('safe', 'RATE_LIMIT', { providerRetryAfterMs: 0 }).providerRetryAfterMs, undefined)
})

test('read allowlists paths and sends only bearer authentication plus internal attribution', async () => {
  const seen = []
  const client = createHualongClient({
    apiKey: 'fixture-secret',
    headers: { authorization: 'wrong', 'x-api-key': 'wrong', 'x-hualong-client': 'worker' },
    fetchImpl: async (url, init) => {
      seen.push([String(url), init.method, init.redirect, init.credentials, new Headers(init.headers)])
      return json({ data: [] })
    },
  })
  for (const path of ['/models', '/models?format=codex', '/image-models', '/video-models']) await client.read(path)
  await assert.rejects(client.read('/usage'), error => error.code === 'INVALID_REQUEST')
  for (const [, method, redirect, credentials, headers] of seen) {
    assert.equal(method, 'GET')
    assert.equal(redirect, 'error')
    assert.equal(credentials, 'omit')
    assert.equal(headers.get('authorization'), 'Bearer fixture-secret')
    assert.equal(headers.get('x-hualong-client'), 'worker')
    assert.equal(headers.has('x-api-key'), false)
  }
  assert.equal(seen.length, 4)
})

test('chat is fixed to POST chat completions and returns the original JSON or SSE response', async () => {
  const stream = new Response('data: {"choices":[]}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  let seen
  const client = createHualongClient({ apiKey: 'fixture-secret', fetchImpl: async (url, init) => {
    seen = { url: String(url), init }
    return stream
  } })
  const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hello' }], stream: true })
  assert.equal(result, stream)
  assert.equal(seen.url, API_BASE + '/chat/completions')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.redirect, 'error')
  assert.equal(seen.init.credentials, 'omit')
  assert.equal(new Headers(seen.init.headers).get('authorization'), 'Bearer fixture-secret')
  assert.deepEqual(JSON.parse(seen.init.body).messages, [{ role: 'user', content: 'hello' }])
  await assert.rejects(client.chat('not json'), error => error.code === 'INVALID_REQUEST')
})

test('HTTP failures bound and discard bodies and classify quota, throttle, and server responses', async () => {
  const secretText = 'fixture-secret ' + '<html>'.repeat(10000)
  const client = createHualongClient({ apiKey: 'fixture-secret', fetchImpl: async (_url, init) => {
    const path = JSON.parse(init.body).model
    if (path === '/quota') return json({ error: { code: 'INSUFFICIENT_BALANCE', message: 'fixture-secret' } }, 403)
    if (path === '/rate') return new Response(secretText, { status: 429, headers: { 'retry-after': '1.5' } })
    return new Response(secretText, { status: 503 })
  } })
  for (const [path, code, status, retry] of [
    ['/quota', 'QUOTA', 403, undefined],
    ['/rate', 'RATE_LIMIT', 429, 1500],
    ['/server', 'SERVER', 503, undefined],
  ]) {
    await assert.rejects(client.chat({ model: path, messages: [] }), error => {
      assert.equal(error.code, code)
      assert.equal(error.status, status)
      assert.equal(error.providerRetryAfterMs, retry)
      assert.equal(error.message.includes('fixture-secret'), false)
      assert.equal(error.message.includes('<html>'), false)
      return true
    })
  }
})

test('redirects, HTML, transports, and malformed JSON fail safely', async () => {
  for (const fetchImpl of [
    async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.invalid' } }),
    async () => new Response('<html>fixture-secret</html>', { headers: { 'content-type': 'text/html' } }),
    async () => { throw new Error('fixture-secret') },
    async () => new Response('{bad json', { headers: { 'content-type': 'application/json' } }),
  ]) {
    const client = createHualongClient({ apiKey: 'fixture-secret', fetchImpl })
    await assert.rejects(client.read('/models'), error => {
      assert.ok(['TRANSPORT', 'INVALID_RESPONSE'].includes(error.code))
      assert.equal(error.message.includes('fixture-secret'), false)
      return true
    })
  }
  const redirected = createHualongClient({ apiKey: 'fixture-secret', fetchImpl: async () => ({
    ok: true, status: 200, redirected: true, headers: new Headers({ 'content-type': 'application/json' }),
  }) })
  await assert.rejects(redirected.chat({ model: 'm', messages: [] }), error => error.code === 'TRANSPORT')
})

test('cancelled and timed out reads never leak abort reasons', async () => {
  const aborted = new AbortController()
  aborted.abort(new Error('fixture-secret'))
  const cancelled = createHualongClient({ apiKey: 'fixture-secret', fetchImpl: async () => assert.fail('fetch after abort') })
  await assert.rejects(cancelled.read('/models', { signal: aborted.signal }), error => {
    assert.equal(error.name, 'AbortError')
    assert.equal(error.message.includes('fixture-secret'), false)
    return true
  })
  const stalled = createHualongClient({ apiKey: 'fixture-secret', fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }) })
  await assert.rejects(stalled.read('/models', { timeoutMs: 10 }), error => error.code === 'TIMEOUT')
})

test('discovery filters media aliases and unsafe IDs without adding models from supplements', async () => {
  const entries = [
    { id: 'text-one', display_name: 'Text One', context_window: 64000, max_output_tokens: 8192,
      supported_reasoning_levels: ['low', { effort: 'high' }] },
    { id: 'image-public-alias' }, { id: 'video-public-alias' },
    { id: 'bad*wildcard' }, { id: '__proto__' }, { id: 'constructor' }, { id: 'prototype' },
    { id: 'control\u0001id' }, { id: 'jev-latest' },
  ]
  const extras = new Map([
    ['/models?format=codex', { models: [{ slug: 'text-one', input_modalities: ['text'], display_name: 'Text One Codex' }, { slug: 'not-in-primary' }] }],
    ['/image-models', { data: [{ id: 'image-real-id', aliases: ['image-public-alias'] }] }],
    ['/video-models', { data: [{ id: 'video-real-id', model: 'video-public-alias' }] }],
  ])
  const models = await discoverModels(clientFor(entries, extras))
  assert.deepEqual(models, [{
    id: 'text-one', name: 'Text One', contextWindow: 64000, maxTokens: 8192,
    reasoningEfforts: ['low', 'high'], inputModalities: ['text'],
  }])
})

test('empty and malformed primary catalog fail-closed without supplement expansion', async () => {
  const empty = await discoverModels(clientFor([]))
  assert.deepEqual(empty, [])
  let supplementCalls = 0
  const malformed = { read: async path => {
    if (path === '/models') return { data: 'bad' }
    supplementCalls++
    return { data: [] }
  } }
  await assert.rejects(discoverModels(malformed), error => error.code === 'DISCOVERY_FAILED')
  assert.equal(supplementCalls, 0)
})

test('Codex metadata is optional and cannot narrow the multi-group primary model list', async () => {
  const entries = [{ id: 'openai-model' }, { id: 'anthropic-model' }, { id: 'gemini-model' }]
  const extras = new Map([
    ['/models?format=codex', { models: [{ slug: 'openai-model', context_window: 128000 }] }],
    ['/image-models', { data: [] }], ['/video-models', { data: [] }],
  ])
  assert.deepEqual((await discoverModels(clientFor(entries, extras))).map(model => model.id), entries.map(model => model.id))
  const emptyCodex = new Map([
    ['/models?format=codex', { models: [] }], ['/image-models', { data: [] }], ['/video-models', { data: [] }],
  ])
  assert.deepEqual((await discoverModels(clientFor(entries, emptyCodex))).map(model => model.id), entries.map(model => model.id))
})

test('retains only standard Chat token and sampling parameter declarations', async () => {
  const models = await discoverModels(clientFor([{ id: 'text-one' }], new Map([
    ['/models?format=codex', { models: [{ slug: 'text-one', supported_parameters: ['max_completion_tokens', 'temperature', 'x-private', 3, 'temperature'] }] }],
    ['/image-models', { data: [] }], ['/video-models', { data: [] }],
  ])))
  assert.deepEqual(models[0].supportedParameters, ['max_completion_tokens', 'temperature'])
})

test('when a media catalog fails, only explicit text-output evidence remains visible', async () => {
  const extras = new Map([
    ['/models?format=codex', { models: [] }],
    ['/image-models', { data: [] }],
    ['/video-models', { error: 'unavailable' }],
  ])
  const client = clientFor([
    { id: 'explicit-text', output_modalities: ['text'] },
    { id: 'unknown-output', input_modalities: ['text'] },
    { id: 'explicit-nontext', output_modalities: ['image'] },
  ], extras)
  assert.deepEqual((await discoverModels(client)).map(model => model.id), ['explicit-text'])
  await assert.rejects(discoverModels(clientFor([{ id: 'unknown-only' }], extras)), error => error.code === 'DISCOVERY_FAILED')
})

test('invalid explicit alias links do not block the catalog and invalid base IDs are filtered', async () => {
  const extras = new Map([
    ['/models?format=codex', { models: [] }],
    ['/image-models', { data: [{ id: 'picture', aliases: ['*bad', null] }] }],
    ['/video-models', { data: [] }],
  ])
  const models = await discoverModels(clientFor([{ id: 'ordinary' }, { id: 'bad*id' }, { id: 'constructor' }], extras))
  assert.deepEqual(models.map(model => model.id), ['ordinary'])
})
