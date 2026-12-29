import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HualongAuthPlugin } from '../index.mjs'

const base = 'https://api.hualong-ai.com/v1'
const { auth, provider } = await HualongAuthPlugin({})
const [method] = auth.methods
const login = (apiKey = 'fixture', signal) => method.authorize({ apiKey }, { signal })
const stored = { type: 'api', key: 'fixture' }
const signed = await auth.loader(async () => stored)
const post = (path, signal) => signed.fetch(base + path, { method: 'POST', signal, body: '{}' })
const json = (status, body) => Response.json(body, { status })

async function stub(send, run) {
  const saved = globalThis.fetch
  globalThis.fetch = send
  try { return await run() } finally { globalThis.fetch = saved }
}

test('one password field, reject bad pastes before any request', async () => {
  assert.equal(auth.methods.length, 1)
  assert.equal(method.prompts.length, 1)
  const [prompt] = method.prompts
  assert.equal(prompt.type, 'password')
  assert.equal(prompt.key, 'apiKey')
  assert.equal(prompt.validate('custom-fixture'), undefined)
  assert.equal(prompt.validate('a'.repeat(128)), undefined)
  let calls = 0
  await stub(async () => { calls++ }, async () => {
    for (const value of [null, '', '  ', 'Bearer fixture', 'fixture\n', 'fix\tture', '密钥', 'a'.repeat(129)]) {
      const result = await login(value)
      assert.equal(result.type, 'failed')
      assert.equal(result.error, prompt.validate(value))
      assert.match(result.error, /密钥|API Key/)
      assert.doesNotMatch(result.error, /fixture/)
    }
    assert.equal((await method.authorize()).type, 'failed')
  })
  assert.equal(calls, 0)
})

test('login checks only the authenticated model list, accepts empty lists, stores no duplicate metadata', async () => {
  for (const data of [[], [{ id: 'chat' }]]) {
    const calls = []
    const result = await stub(async (url, opts) => {
      calls.push([url, opts.method ?? 'GET', new Headers(opts.headers).get('authorization'), opts.redirect, opts.credentials])
      return json(200, { data })
    }, () => login(' fixture '))
    assert.deepEqual(result, { type: 'success', key: 'fixture' })
    assert.deepEqual(calls, [[base + '/models', 'GET', 'Bearer fixture', 'error', 'omit']])
  }
})

test('invalid, expired, forbidden, throttled, malformed or unrecognized replies cannot save a login', async () => {
  for (const [status, code, text] of [
    [401, 'INVALID_API_KEY', /无效/], [401, 'API_KEY_DISABLED', /停用/], [401, 'USER_INACTIVE', /账号已停用/],
    [403, 'API_KEY_EXPIRED', /过期/], [403, 'GROUP_NOT_ALLOWED', /分组/], [403, 'ACCESS_DENIED', /白名单/],
    [403, 'SUBSCRIPTION_NOT_FOUND', /订阅/], [429, 'INVALID_AUTH_RATE_LIMITED', /失败次数过多/],
    [429, 'TOO_MANY_REQUESTS', /频繁/], [503, 'INSUFFICIENT_BALANCE', /稍后重试/],
    [503, 'INVALID_API_KEY', /稍后重试/],
  ]) {
    const result = await stub(async () => json(status, { code, message: 'private-response' }), login)
    assert.equal(result.type, 'failed')
    assert.match(result.error, text)
    assert.doesNotMatch(JSON.stringify(result), /fixture|private-response/)
  }
  for (const response of [json(200, { data: [{}] }), new Response('<html>private-response'),
    json(200, { error: { code: 'INVALID_API_KEY' } }), json(403, { error: { code: 'INSUFFICIENT_BALANCE' } }),
    new Response('private-response', { status: 502 })]) {
    const result = await stub(async () => response, login)
    assert.equal(result.type, 'failed')
    assert.doesNotMatch(JSON.stringify(result), /fixture|private-response/)
  }
})

test('only exact billing stops allow checking quota while discovery still explains the problem', async () => {
  for (const [status, code, text] of [[403, 'INSUFFICIENT_BALANCE', /余额不足/],
    [429, 'API_KEY_QUOTA_EXHAUSTED', /密钥额度/], [429, 'USAGE_LIMIT_EXCEEDED', /本期额度/]]) {
    await stub(async url => url.includes('/usage?') ? json(200, { mode: 'unrestricted', balance: 0 })
      : json(status, { code }), async () => {
      assert.equal((await login()).type, 'success')
      await assert.rejects(provider.models({}, { auth: stored }), err => text.test(err.message) && err.signIn === 'kept')
      assert.equal((await auth.usage(async () => stored)).windows[0].balance, 0)
    })
  }
})

test('inference keeps each wire format, status and retry timing, discards sensitive upstream details', async () => {
  for (const [path, status, body, text, state] of [
    ['/chat/completions', 401, { code: 'INVALID_API_KEY' }, /无效/, 'expired'],
    ['/responses', 401, { error: { code: 'model_not_found' } }, /模型/, 'kept'],
    ['/responses', 401, { error: { message: 'model abc not available' } }, /模型/, 'kept'],
    ['/responses', 401, { error: { code: 'model_not_found', message: 'token invalid' } }, /无效/, 'expired'],
    ['/responses', 429, { error: { code: 'insufficient_quota' } }, /额度不足/, 'kept'],
    ['/messages', 403, { code: 'API_KEY_EXPIRED' }, /过期/, 'expired'],
    ['/messages', 404, { type: 'error', error: { type: 'not_found_error' } }, /模型/, 'kept'],
    ['/messages/count_tokens', 403, { code: 'GROUP_DISABLED' }, /分组/, 'kept'],
    ['/responses/compact', 502, { code: 'private-response' }, /稍后重试/, 'kept'],
  ]) {
    const res = await stub(async () => Response.json({ message: 'private-response', ...body }, { status, headers: {
      'retry-after': '15', 'x-ratelimit-remaining-tokens': '2', 'content-length': '666',
      'x-magpie-sign-in': 'renewed', 'set-cookie': 'private-response', 'x-private': 'private-response',
    } }), () => post(path))
    assert.equal(res.status, status)
    assert.equal(res.headers.get('x-magpie-sign-in'), state)
    assert.equal(res.headers.get('retry-after'), '15')
    assert.equal(res.headers.get('x-ratelimit-remaining-tokens'), '2')
    assert.notEqual(res.headers.get('content-length'), '666')
    const output = await res.json()
    assert.match(output.error.message, text)
    assert.doesNotMatch(JSON.stringify([output, ...res.headers]), /private-response|fixture/)
    if (path.startsWith('/messages')) assert.equal(output.type, 'error')
    else assert.ok('code' in output.error)
  }
})

test('network loss, timeout and cancellation remain distinct without exposing transport details', async () => {
  for (const [name, text] of [['TypeError', /网络/], ['TimeoutError', /超时/]]) {
    await stub(async () => { throw Object.assign(new Error('private-response'), { name }) }, async () => {
      const result = await login()
      assert.equal(result.type, 'failed')
      assert.match(result.error, text)
      assert.doesNotMatch(result.error, /private-response/)
      await assert.rejects(post('/responses'), err => text.test(err.message) && !err.message.includes('private-response'))
    })
  }
  for (const run of [signal => login('fixture', signal), signal => post('/messages', signal)]) {
    const controller = new AbortController()
    let calls = 0
    await stub(async () => { calls++; controller.abort(); throw new Error('private-response') }, async () => {
      await assert.rejects(run(controller.signal), { name: 'AbortError' })
      await assert.rejects(run(controller.signal), { name: 'AbortError' })
    })
    assert.equal(calls, 1)
  }
})

test('oversized or HTML gateway errors fall back to safe, bounded Chinese diagnostics', async () => {
  for (const body of ['<html>private-response', JSON.stringify({ code: 'private-response', message: 'x'.repeat(20000) })]) {
    const res = await stub(async () => new Response(body, { status: 503 }), () => post('/chat/completions'))
    const text = await res.text()
    assert.match(text, /稍后重试/)
    assert.doesNotMatch(text, /private-response/)
    assert.ok(text.length < 500)
  }
})

test('a proxy HTML challenge is never delivered to the client as a successful completion', async () => {
  const response = await stub(async () => new Response('<html>private-response', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  }), () => post('/responses'))
  assert.equal(response.status, 502)
  assert.equal(response.headers.get('x-magpie-sign-in'), 'kept')
  const detail = await response.text()
  assert.match(detail, /稍后重试/)
  assert.doesNotMatch(detail, /private-response/)
})

test('a caller can cancel while receiving the error body', async () => {
  const controller = new AbortController()
  const stream = new ReadableStream({
    pull() { controller.abort() },
  }, { highWaterMark: 0 })
  await assert.rejects(stub(async () => new Response(stream, { status: 403 }), () =>
    post('/messages', controller.signal)), { name: 'AbortError' })
})

test('normal and SSE payloads stay byte-for-byte identical on all three conversation routes', async () => {
  for (const path of ['/chat/completions', '/responses', '/messages']) {
    for (const streaming of [false, true]) {
      const type = streaming ? 'text/event-stream' : 'application/json'
      const payload = streaming ? 'data: {"text":"你好"}\n\ndata: [DONE]\n\n' : '{ "text": "你好" }'
      const response = new Response(payload, { headers: { 'content-type': type } })
      const received = await stub(async () => response, () => post(path))
      assert.equal(received, response)
      assert.equal(received.bodyUsed, false)
      assert.equal(await received.text(), payload)
    }
  }
})
