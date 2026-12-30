import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import CredentialProvider from '@deepseek-ai/dsh-credentials'
import { LlmRuntime, BlockAssembler } from '@deepseek-ai/dsh-llm'
import * as plugin from '../src/index.mjs'
import { HualongAdapter } from '../src/provider.mjs'
import { API_BASE, KEY_REF, PROVIDER_ID } from '../src/core.mjs'

const A = 'synthetic-fixture-alpha'
const B = 'synthetic-fixture-beta'
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const sse = chunks => new Response(chunks.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('') + 'data: [DONE]\n\n', {
  headers: { 'content-type': 'text/event-stream' },
})
const frame = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] })
const user = { role: 'user', content: [{ type: 'text', text: 'Run a local fixture tool.' }] }

function wire() {
  const calls = []
  let roster = undefined
  const fetchImpl = async (input, init) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    const key = headers.get('authorization')?.replace('Bearer ', '')
    assert.equal(url.origin, 'https://api.hualong-ai.com')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.match(headers.get('user-agent'), /deepseek-harness/)
    const model = key === A ? 'alpha' : 'beta'
    calls.push({ path: url.pathname + url.search, key, init })
    if (url.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(init.body)
      if (body.messages.some(message => message.role === 'tool')) return sse([frame({ content: 'Tool result received.' }, 'stop')])
      if (body.tools?.length) return sse([
        frame({ tool_calls: [{ index: 0, id: 'call-fixture', function: { name: 'echo', arguments: '{"value":' } }] }),
        frame({ tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }] }, 'tool_calls'),
      ])
      return sse([frame({ content: model + ' reply' }, 'stop')])
    }
    if (url.pathname === '/v1/models' && !url.search) return json({ data: roster ?? [{ id: model, input_modalities: ['text'] }] })
    if (url.search === '?format=codex') return json({ models: [{ slug: model, context_window: 65536, input_modalities: ['text'] }] })
    return json({ models: [], data: [], image_models: [], video_models: [] })
  }
  return { calls, fetchImpl, roster(value) { roster = value } }
}

class MemoryCredentials extends CredentialProvider {
  constructor(ctx) { super(ctx); this.values = new Map() }
  async resolve(ref) { return this.values.has(ref) ? { value: this.values.get(ref), source: 'fixture-memory' } : undefined }
  async set(ref, value) { this.values.set(ref, value); this.notifyUpdated(ref) }
  async unset(ref) { this.values.delete(ref); this.notifyUpdated(ref) }
}

async function host(t, fixture) {
  const original = globalThis.fetch
  globalThis.fetch = fixture.fetchImpl
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(plugin, plugin.Config({}))
  t.after(async () => { await ctx.fiber.dispose(); globalThis.fetch = original })
  return ctx
}

test('real DSH runtime registers the provider and performs no network I/O without a key', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  assert.equal(ctx.llm.listProviders()[0].id, PROVIDER_ID)
  assert.deepEqual(await ctx.llm.listModels(PROVIDER_ID), [])
  assert.equal(fixture.calls.length, 0)
  assert.equal(ctx.llm.listConfigurableProviders()[0].defaultBaseURL, API_BASE)
})

test('credential writes and removal update the real DSH model catalog', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  let updates = 0
  ctx.on('llm/models-updated', () => { updates++ })
  await ctx.credentials.set(KEY_REF, A)
  assert.equal((await ctx.llm.listModels(PROVIDER_ID))[0].id, 'alpha')
  const count = fixture.calls.length
  await ctx.llm.listModels(PROVIDER_ID)
  assert.equal(fixture.calls.length, count)
  await ctx.credentials.set(KEY_REF, B)
  assert.equal((await ctx.llm.listModels(PROVIDER_ID))[0].id, 'beta')
  await ctx.credentials.unset(KEY_REF)
  assert.deepEqual(await ctx.llm.listModels(PROVIDER_ID), [])
  assert.equal(updates, 3)
})

test('candidate-key discovery does not save the candidate or allow arbitrary endpoints', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  await ctx.credentials.set(KEY_REF, A)
  const models = await ctx.llm.discoverModels('dsh-hualong', { provider: PROVIDER_ID, apiKey: B })
  assert.equal(models[0].id, 'beta')
  assert.equal((await ctx.credentials.resolve(KEY_REF)).value, A)
  const count = fixture.calls.length
  await assert.rejects(ctx.llm.discoverModels('dsh-hualong', { baseURL: 'https://example.invalid/v1', apiKey: A }), { code: 'INVALID_DISCOVERY' })
  assert.equal(fixture.calls.length, count)
})

test('prepared calls retain one credential and model generation across key changes', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  await ctx.credentials.set(KEY_REF, A)
  const adapter = new HualongAdapter({ resolveKey: async () => (await ctx.credentials.resolve(KEY_REF))?.value, fetchImpl: fixture.fetchImpl })
  const prepared = await adapter.prepareCall(PROVIDER_ID, 'alpha')
  await ctx.credentials.set(KEY_REF, B)
  const chunks = await Array.fromAsync(prepared.stream({ provider: PROVIDER_ID, model: 'alpha', messages: [user] }))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(fixture.calls.findLast(call => call.path.endsWith('/chat/completions')).key, A)
  assert.equal((await adapter.listModels(PROVIDER_ID))[0].id, 'beta')
})

test('DSH assembles a complete two-request tool round trip', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  await ctx.credentials.set(KEY_REF, A)
  const options = {
    provider: PROVIDER_ID, model: 'alpha', messages: [user],
    tools: [{ name: 'echo', description: 'A harmless test tool', parameters: { type: 'object', properties: { value: { type: 'string' } } } }],
  }
  const first = new BlockAssembler()
  for await (const chunk of ctx.llm.stream(options)) first.push(chunk)
  assert.equal(first.finish.kind, 'tool-calls')
  const call = first.blocks().find(block => block.type === 'tool-call')
  assert.equal(call.name, 'echo')
  assert.deepEqual(JSON.parse(call.arguments), { value: 'hello' })
  const assistant = first.message({ provider: PROVIDER_ID, model: 'alpha' })
  const second = new BlockAssembler()
  for await (const chunk of ctx.llm.stream({ ...options, messages: [user, assistant, {
    id: 'fixture-tool-message', role: 'tool', source: { kind: 'tool', callId: call.id }, toolCallId: call.id,
    content: [{ type: 'text', text: 'hello' }],
  }] })) second.push(chunk)
  assert.equal(second.finish.kind, 'stop')
  assert.equal(second.blocks()[0].text, 'Tool result received.')
  const requests = fixture.calls.filter(call => call.path.endsWith('/chat/completions'))
  assert.equal(requests.length, 2)
  assert.equal(JSON.parse(requests[1].init.body).messages.at(-1).tool_call_id, call.id)
})

test('empty refreshed catalog replaces the old list after TTL', async () => {
  const fixture = wire()
  let now = 1000
  const adapter = new HualongAdapter({ resolveKey: async () => A, fetchImpl: fixture.fetchImpl, now: () => now, ttlMs: 10 })
  assert.equal((await adapter.listModels(PROVIDER_ID)).length, 1)
  fixture.roster([])
  now += 11
  assert.deepEqual(await adapter.listModels(PROVIDER_ID), [])
})

test('old-key catalog refresh cannot publish after a key update', async () => {
  const fixture = wire()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let key = A
  const adapter = new HualongAdapter({
    resolveKey: async () => key,
    fetchImpl: async (url, options) => {
      if (String(url) === API_BASE + '/models' && new Headers(options.headers).get('authorization') === 'Bearer ' + A) {
        entered.resolve()
        await release.promise
      }
      return fixture.fetchImpl(url, options)
    },
  })
  const old = adapter.listModels(PROVIDER_ID)
  const rejection = assert.rejects(old)
  await entered.promise
  key = B
  adapter.invalidate()
  release.resolve()
  await rejection
  assert.equal((await adapter.listModels(PROVIDER_ID))[0].id, 'beta')
})

test('cancellation is normalized by the real DSH runtime', async t => {
  const fixture = wire()
  const ctx = await host(t, fixture)
  await ctx.credentials.set(KEY_REF, A)
  const controller = new AbortController()
  controller.abort()
  const chunks = await Array.fromAsync(ctx.llm.stream({ provider: PROVIDER_ID, model: 'alpha', messages: [user], signal: controller.signal }))
  assert.equal(chunks.at(-1).type, 'finish')
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
})
