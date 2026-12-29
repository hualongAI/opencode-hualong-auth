import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as entry from '../index.mjs'

const base = 'https://api.hualong-ai.com/v1'
const hooks = await entry.HualongAuthPlugin({})
const auth = { type: 'api', key: 'fixture' }
const getAuth = async () => auth
const provider = { models: {} }
const models = (options = {}) => hooks.provider.models(provider, { auth, ...options })
const usage = () => hooks.auth.usage(getAuth)
const json = (body, status = 200) => Response.json(body, { status })

// The test suite has no network fallback. All fixtures are synthetic.
async function stub(send, run) {
  const saved = globalThis.fetch
  globalThis.fetch = send
  try { return await run() } finally { globalThis.fetch = saved }
}
const card = body => stub(async () => json(body), usage)

test('one plugin export, package metadata, login and approved square brand icon', async () => {
  assert.deepEqual(Object.keys(entry), ['HualongAuthPlugin'])
  const cfg = {}
  await hooks.config(cfg)
  assert.deepEqual(Object.keys(cfg.provider), ['hualong-ai'])
  const hualong = cfg.provider['hualong-ai']
  assert.equal(hualong.name, '华龙算力')
  assert.equal(hualong.api, base)
  assert.equal(hualong.passthrough, true)
  assert.notEqual(hualong.decide, true)
  assert.equal(hooks.auth.provider, hooks.provider.id)
  assert.equal(hooks.provider.id, 'hualong-ai')
  assert.equal(hooks.auth.methods[0].type, 'api')
  assert.equal(hooks.auth.keysUrl, 'https://api.hualong-ai.com/keys')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(pkg.name, 'opencode-hualong-auth')
  assert.equal(pkg.license, 'MIT')
  assert.ok(pkg.files.includes('LICENSE'))
  assert.match(readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'), /^MIT License/)
  assert.equal(pkg.repository.url, 'git+https://github.com/hualongAI/opencode-hualong-auth.git')
  assert.equal(pkg.bugs.url, 'https://github.com/hualongAI/opencode-hualong-auth/issues')
  assert.deepEqual(pkg.publishConfig, { access: 'public', registry: 'https://registry.npmjs.org/' })
  assert.notEqual(pkg.private, true)
  assert.deepEqual(Object.keys(pkg.scripts), ['test'])
  assert.deepEqual(pkg.dependencies ?? {}, {})
  for (const tag of ['opencode', 'opencode-plugin', 'magpie-plugin', 'magpie', 'hualong-ai']) assert.ok(pkg.keywords.includes(tag))
  for (const name of ['index.mjs', 'models.mjs', 'usage.mjs', 'errors.mjs']) assert.ok(pkg.files.includes(name))
  const { magpie } = pkg
  assert.equal(magpie.name, hualong.name)
  for (const s of Object.values(magpie.summary)) assert.ok(Buffer.byteLength(s) <= 300)
  assert.match(magpie.icon, /^data:image\/png;base64,/)
  assert.ok(magpie.icon.length < 1_000_000)
  const png = Buffer.from(magpie.icon.split(',')[1], 'base64')
  assert.ok(pkg.files.includes('assets/hualong.png'))
  assert.ok(png.equals(readFileSync(new URL('../assets/hualong.png', import.meta.url))))
  assert.equal(png.readUInt32BE(16), 1024)
  assert.equal(png.readUInt32BE(20), 1024)
  // Match the approved 象牙墨灰.png without requiring the local brand folder.
  assert.equal(createHash('sha256').update(png).digest('hex'),
    'a734721f6dba2c89d7a911aceabf1089578db78310d50ece70ceecd7fac72619')
})

test('preserves existing provider settings and does not contact the site before login', async () => {
  const cfg = { provider: { 'hualong-ai': { name: '自定义' }, hualong: { name: '旧版' } } }
  await hooks.config(cfg)
  assert.deepEqual(cfg.provider['hualong-ai'], { name: '自定义' })
  assert.deepEqual(cfg.provider.hualong, { name: '旧版' })
  await stub(() => assert.fail('unexpected network'), async () => {
    assert.deepEqual(await hooks.auth.loader(async () => undefined), {})
    assert.equal(await hooks.provider.models(provider), provider.models)
    assert.equal(await models({ local: true }), provider.models)
    await assert.rejects(hooks.auth.loader(async () => ({ ...auth, key: '   ' })), { signIn: 'expired' })
  })
})

test('per-key union, aliases, multimedia catalogs and Codex metadata, no price guesses', async () => {
  const calls = []
  const responses = {
    '/models': { data: [
      { id: 'a', display_name: '展示名' }, { id: 'vendor/b' }, { id: 'a' }, { id: 'jev-latest' },
      { id: 'picture' }, { id: 'film' }, { id: 'route-*' }, { id: '__proto__' },
    ] },
    '/models?format=codex': { models: [
      { slug: 'a', context_window: 65536, max_context_window: 131072, input_modalities: ['text', 'image'],
        supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }], service_tiers: [{ id: 'priority' }] },
      { slug: 'not-authorized' },
    ] },
    '/image-models': { data: [{ id: 'picture' }] },
    '/video-models': { data: [{ id: 'film' }] },
  }
  const found = await stub(async (url, init) => {
    calls.push([url, new Headers(init.headers).get('authorization'), init.redirect])
    return json(responses[url.slice(base.length)])
  }, models)
  assert.deepEqual(calls, Object.keys(responses).map(path => [base + path, 'Bearer fixture', 'error']))
  assert.deepEqual(Object.keys(found), ['a', 'vendor/b'])
  assert.equal(found.a.name, '展示名')
  assert.equal(found.a.capabilities.input.image, true)
  assert.equal(found.a.limit.context, 65536)
  assert.equal(found.a.maxContext, 131072)
  assert.deepEqual(found.a.serviceTiers, ['priority'])
  assert.deepEqual(Object.keys(found.a.variants), ['high', 'low'])
  assert.deepEqual(found.a.also, ['@ai-sdk/openai', '@ai-sdk/anthropic'])
  assert.equal(found.a.cost, undefined)
  assert.equal(found['vendor/b'].api.id, 'vendor/b')
  assert.equal(found['vendor/b'].capabilities, undefined)
})

test('empty list clears stale models, invalid/failed list throws for host fallback', async () => {
  assert.deepEqual(await stub(async () => json({ data: [] }), models), {})
  for (const res of [json({}), json({ data: [{}] }), new Response('<html>'), json({}, 503)]) {
    await assert.rejects(stub(async () => res, models), /华龙算力/)
  }
  const found = await stub(async url => url === base + '/models' ? json({ data: [{ id: 'ok' }] }) : json({}, 503), models)
  assert.deepEqual(Object.keys(found), ['ok'])
})

test('only invalid credentials expire login, no upstream body in diagnostics', async () => {
  for (const [status, code, expired] of [[401, 'INVALID_API_KEY', true], [403, 'API_KEY_EXPIRED', true],
    [403, 'INSUFFICIENT_BALANCE', false], [429, 'USAGE_LIMIT_EXCEEDED', false], [503, 'BUSY', false]]) {
    await stub(async () => json({ code, message: 'private-response' }, status), async () => {
      await assert.rejects(models(), e => !e.message.includes('private-response') && (e.signIn === 'expired') === expired)
      const u = await usage()
      assert.equal(u.signIn, expired ? 'expired' : 'kept')
      assert.doesNotMatch(u.error, /private-response/)
    })
  }
})

test('two concurrent accounts keep separate headers, POST bytes, abort signals and streams', async () => {
  const load = key => hooks.auth.loader(async () => ({ type: 'api', key }))
  const [a, b] = await Promise.all([load('first'), load('second')])
  const payload = new TextEncoder().encode('{ "model": "a", "stream":true }')
  const signal = new AbortController().signal
  const seen = []
  const stream = new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  const limited = new Response('busy', { status: 429, headers: { 'retry-after': '12' } })
  await stub(async (url, opts) => {
    seen.push([url, opts.headers.get('authorization')])
    for (const header of ['cookie', 'x-api-key', 'x-goog-api-key', 'x-magpie-caller-via']) assert.ok(!opts.headers.has(header))
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.body, payload)
    assert.equal(opts.signal, signal)
    assert.equal(opts.headers.get('anthropic-version'), '2023-06-01')
    return url.endsWith('/responses') ? limited : stream
  }, async () => {
    const init = { method: 'POST', body: payload, signal, headers: {
      authorization: 'unused', 'x-api-key': 'unused', cookie: 'unused', 'x-goog-api-key': 'unused',
      'x-magpie-caller-via': 'unused', 'anthropic-version': '2023-06-01',
    } }
    const results = await Promise.all([a.fetch(base + '/messages?beta=true&key=unused', init),
      b.fetch(new URL(base + '/responses'), init), a.fetch(base + '/chat/completions', init)])
    assert.equal(results[0], stream)
    assert.equal(results[1].status, 429)
    assert.equal(results[1].headers.get('retry-after'), '12')
    assert.equal(results[1].headers.get('x-magpie-sign-in'), 'kept')
    assert.match((await results[1].json()).error.message, /频繁/)
    assert.equal(results[2], stream)
    assert.equal(stream.bodyUsed, false)
  })
  assert.deepEqual(seen, [[base + '/messages?beta=true', 'Bearer first'], [base + '/responses', 'Bearer second'],
    [base + '/chat/completions', 'Bearer first']])
})

test('only supported HTTPS inference endpoints receive credentials', async () => {
  const signed = await hooks.auth.loader(getAuth)
  await stub(() => assert.fail('unexpected network'), async () => {
    for (const url of ['http://api.hualong-ai.com/v1/messages', 'https://example.org/v1/responses', base + '/usage']) {
      await assert.rejects(signed.fetch(url, { method: 'POST' }), /仅支持/)
    }
    await assert.rejects(signed.fetch(base + '/responses', { method: 'GET' }), /仅支持/)
  })
})

test('cancelled catalog and usage refresh never issue a request', async () => {
  const signal = AbortSignal.abort()
  let count = 0
  await stub(async () => { count++; return json({ data: [] }) }, async () => {
    await assert.rejects(models({ signal }), { name: 'AbortError' })
    await assert.rejects(hooks.auth.usage(getAuth, provider, { signal }), { name: 'AbortError' })
  })
  assert.equal(count, 0)
})

test('a second login cannot borrow the first key’s list or quota', async () => {
  const second = { type: 'api', key: 'alternate' }
  await stub(async (url, init) => {
    const first = new Headers(init.headers).get('authorization') === 'Bearer fixture'
    if (url.startsWith(base + '/usage?')) return json({ mode: 'unrestricted', balance: first ? 10 : 23 })
    if (url === base + '/models') return json({ data: [{ id: first ? 'one' : 'two' }] })
    return json({ data: [] })
  }, async () => {
    const [a, b, one, two] = await Promise.all([
      models(), models({ auth: second }), usage(), hooks.auth.usage(async () => second),
    ])
    assert.deepEqual(Object.keys(a), ['one'])
    assert.deepEqual(Object.keys(b), ['two'])
    assert.equal(one.windows[0].balance, 10)
    assert.equal(two.windows[0].balance, 23)
  })
})

test('wallet and daily summary use actual_cost, never list price or estimated percentages', async () => {
  let request
  const u = await stub(async url => {
    request = new URL(url)
    return json({ mode: 'unrestricted', planName: '钱包余额', balance: 0, usage: {
      today: { requests: 3, total_tokens: 12345, actual_cost: 0.00123, cost: 10 },
    } })
  }, usage)
  assert.equal(request.pathname, '/v1/usage')
  assert.equal(request.searchParams.get('days'), '1')
  assert.equal(u.windows[0].balance, 0)
  assert.equal(u.windows[0].balanceText, '$0.00')
  assert.equal(u.windows[0].used, undefined)
  assert.equal(u.windows[1].display, '3 次 · 12,345 tokens · $0.00123')
  assert.equal(u.windows[1].aside, true)
  const debt = await card({ mode: 'unrestricted', balance: -0.3 })
  assert.equal(debt.windows[0].balance, 0)
  assert.equal(debt.windows[0].balanceText, '-$0.30')
})

test('key quota and rolling windows convert dollars to percentages, retaining explicit reset times', async () => {
  const start = '2030-01-01T00:00:00Z', reset = '2030-01-01T05:00:00Z'
  const u = await card({ mode: 'quota_limited', expires_at: '2099-01-01T00:00:00Z',
    quota: { limit: 40, used: 12, remaining: 28 }, rate_limits: [
      { window: '5h', used: 1, limit: 4, window_start: start, reset_at: reset },
      { window: '1d', used: 6, limit: 5, window_start: start }, { window: '7d', used: 0, limit: 10 },
    ] })
  assert.equal(u.balance, '密钥剩余 $28.00')
  assert.deepEqual(u.windows.map(w => w.used), [30, 25, 120, 0])
  assert.deepEqual(u.windows.slice(1).map(w => w.span), [18000, 86400, 604800])
  assert.equal(u.windows[1].resetsAt, reset)
  assert.equal(u.windows[2].startsAt, undefined)
  assert.equal(u.until, '2099-01-01T00:00:00Z')
  assert.equal((await card({ mode: 'quota_limited', status: 'expired', isValid: true })).signIn, 'expired')
})

test('subscription handles missing data, exhausted and unlimited plans without a fake wallet', async () => {
  const sample = { mode: 'unrestricted', planName: '订阅' }
  const u = await card({ ...sample, remaining: 0, subscription: {
    daily_limit_usd: 5, daily_usage_usd: 5, weekly_limit_usd: 10, weekly_usage_usd: 6,
    monthly_limit_usd: 80, monthly_usage_usd: 20, expires_at: '2030-01-01T00:00:00Z',
  } })
  assert.equal(u.plan, '订阅')
  assert.equal(u.until, '2030-01-01T00:00:00Z')
  assert.deepEqual(u.windows.map(w => w.used), [100, 60, 25])
  assert.equal(u.balance, '本期可用 $0.00')
  const unlimited = await card({ ...sample, remaining: -1, subscription: { daily_limit_usd: null, weekly_limit_usd: 0 } })
  assert.deepEqual(unlimited.windows, [])
  assert.equal(unlimited.balance, '无周期限额')
  assert.match((await card(sample)).error, /订阅明细/)
  assert.match((await card({})).error, /格式异常/)
})
