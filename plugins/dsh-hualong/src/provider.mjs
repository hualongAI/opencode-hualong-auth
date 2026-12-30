import { createHash } from 'node:crypto'
import { LlmAdapter, LlmError, attributionHeaders, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PROVIDER_ID, createHualongClient, discoverModels, normalizeApiKey, HualongError } from './core.mjs'
import { buildChatRequest, streamChatResponse } from './chat.mjs'

const fingerprint = key => createHash('sha256').update(key).digest('hex')

export function providerError(error, signal) {
  if (signal?.aborted || error?.name === 'AbortError') return new LlmError('请求已取消。', 'ABORTED')
  if (error instanceof LlmError) return error
  if (error instanceof HualongError) {
    return new LlmError(error.message, error.code, {
      ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs: error.providerRetryAfterMs }),
    })
  }
  return new LlmError('华龙连接失败，请稍后重试。', 'TRANSPORT')
}

export class HualongAdapter extends LlmAdapter {
  constructor({ resolveKey, fetchImpl = globalThis.fetch, notify = () => {}, now = Date.now, ttlMs = 60_000 }) {
    super()
    this.resolveKey = resolveKey
    this.fetchImpl = fetchImpl
    this.notify = notify
    this.now = now
    this.ttlMs = ttlMs
    this.generation = 0
    this.catalog = undefined
    this.controllers = new Set()
    this.retry = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'HuaLong')
  }

  providerInfo(provider) { return { id: provider, name: 'HuaLong 华龙算力' } }
  providerRetryPolicy() { return this.retry }

  invalidate() {
    this.generation++
    this.catalog = undefined
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
  }

  client(key) {
    return createHualongClient({ apiKey: key, fetchImpl: this.fetchImpl, headers: attributionHeaders() })
  }

  async key() {
    const value = await this.resolveKey()
    return value === undefined ? undefined : normalizeApiKey(value)
  }

  async testKey(raw, signal) {
    try { return await discoverModels(this.client(normalizeApiKey(raw)), { signal }) }
    catch (error) { throw providerError(error, signal) }
  }

  async snapshot(signal) {
    signal?.throwIfAborted()
    const key = await this.key()
    signal?.throwIfAborted()
    if (key === undefined) {
      if (this.catalog) this.invalidate()
      throw new LlmError('请在设置的 HuaLong 页面填写华龙 API Key。', 'MISSING_CREDENTIAL')
    }
    const digest = fingerprint(key)
    const cached = this.catalog
    if (cached?.digest === digest && this.now() - cached.at < this.ttlMs) {
      return { key, models: cached.models }
    }
    if (cached && cached.digest !== digest) this.invalidate()
    const generation = this.generation
    const controller = new AbortController()
    this.controllers.add(controller)
    const operation = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      const models = await discoverModels(this.client(key), { signal: operation })
      operation.throwIfAborted()
      const currentKey = await this.key()
      operation.throwIfAborted()
      if (generation !== this.generation || currentKey === undefined || fingerprint(currentKey) !== digest) {
        throw new LlmError('API Key 已更新，请重新刷新模型。', 'DISCOVERY_FAILED')
      }
      this.catalog = { digest, models: structuredClone(models), at: this.now() }
      return { key, models: this.catalog.models }
    } catch (error) {
      // Expired catalogs are never used to mask a failed permission refresh.
      if (generation === this.generation && this.catalog?.digest === digest) this.catalog = undefined
      throw providerError(error, operation)
    } finally { this.controllers.delete(controller) }
  }

  async listModels(provider) {
    this.assertProvider(provider)
    try {
      const snapshot = await this.snapshot()
      return snapshot.models.map(({ id, name }) => ({ provider, id, name, inputModalities: ['text'] }))
    } catch (error) {
      if (error?.code === 'MISSING_CREDENTIAL') return []
      throw providerError(error)
    }
  }

  assertProvider(provider) {
    if (provider !== PROVIDER_ID) throw new LlmError('该模型供应商未由 HuaLong 插件提供。', 'NO_ADAPTER')
  }

  descriptor(snapshot, provider, model) {
    this.assertProvider(provider)
    const descriptor = snapshot.models.find(entry => entry.id === model)
    if (!descriptor) throw new LlmError('当前 Key 的目录中没有此模型，请重新选择模型。', 'UNKNOWN_MODEL')
    return descriptor
  }

  modelInfo(descriptor, provider) {
    return {
      provider, id: descriptor.id, name: descriptor.name,
      inputModalities: ['text'], systemPromptUpdate: 'in-history',
      ...(descriptor.contextWindow ? { context: { contextWindow: descriptor.contextWindow } } : {}),
      ...(descriptor.reasoningEfforts?.length ? {
        reasoning: { efforts: descriptor.reasoningEfforts.map(id => ({ id, name: id })) },
      } : {}),
    }
  }

  async resolveModel(provider, model, signal) {
    try {
      const snapshot = await this.snapshot(signal)
      return this.modelInfo(this.descriptor(snapshot, provider, model), provider)
    } catch (error) { throw providerError(error, signal) }
  }

  async prepareCall(provider, model, signal) {
    try {
      const snapshot = await this.snapshot(signal)
      const descriptor = structuredClone(this.descriptor(snapshot, provider, model))
      return {
        model: this.modelInfo(descriptor, provider),
        stream: options => {
          if (options.provider !== provider || options.model !== model) {
            throw new LlmError('请求与已准备的 HuaLong 模型不一致。', 'INVALID_PREPARED_CALL')
          }
          return this.streamSnapshot(options, snapshot.key, descriptor)
        },
      }
    } catch (error) { throw providerError(error, signal) }
  }

  async *stream(options) {
    const prepared = await this.prepareCall(options.provider, options.model, options.signal)
    yield* prepared.stream(options)
  }

  async *streamSnapshot(options, key, descriptor) {
    const consumer = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, consumer.signal]) : consumer.signal
    try {
      signal.throwIfAborted()
      const body = buildChatRequest(options, descriptor)
      const response = await this.client(key).chat(body, { signal })
      yield* streamChatResponse(response, { signal })
    } catch (error) { throw providerError(error, signal) }
    finally { consumer.abort() }
  }
}
