import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { HualongAdapter } from './provider.mjs'
import { API_BASE, KEY_REF, PROVIDER_ID } from './core.mjs'

export const name = 'dsh-hualong'
export const inject = ['llm', 'credentials']
export const Config = z.object({})

export function apply(ctx) {
  const ref = credentialRef(KEY_REF)
  const settingsNs = ctx.fiber.entry?.options.id ?? name
  const notify = () => {
    try { ctx.emit('llm/models-updated', PROVIDER_ID) }
    catch { ctx.logger.warn('HuaLong 模型更新通知未送达，请手动刷新模型列表。') }
  }
  const adapter = new HualongAdapter({
    resolveKey: async () => (await ctx.credentials.resolve(ref))?.value,
    notify,
  })
  ctx.llm.registerAdapter([PROVIDER_ID], adapter)
  ctx.llm.registerConfigurableProviders([{
    provider: PROVIDER_ID, displayName: 'HuaLong 华龙算力', settingsNs, settingsPath: [],
    declared: false, defaultBaseURL: API_BASE, nativeAuth: { env: [KEY_REF], oauth: false },
  }])
  ctx.llm.registerModelDiscovery(name, async (request, signal) => {
    if ((request.provider && request.provider !== PROVIDER_ID)
      || (request.baseURL && request.baseURL !== API_BASE)
      || (request.api && request.api !== 'openai-completions')) {
      throw new LlmError('HuaLong 插件仅连接固定的华龙 API 地址。', 'INVALID_DISCOVERY')
    }
    const key = request.apiKey ?? (await ctx.credentials.resolve(ref))?.value
    if (key === undefined) throw new LlmError('请先填写华龙 API Key。', 'MISSING_CREDENTIAL')
    return adapter.testKey(key, signal)
  })
  ctx.on('credentials/reference-updated', changed => {
    if (changed !== ref) return
    adapter.invalidate()
    notify()
  })
  ctx.effect(() => () => adapter.invalidate())
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
