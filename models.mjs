export const CHAT = '@ai-sdk/openai-compatible'
const RESPONSES = '@ai-sdk/openai'
const MESSAGES = '@ai-sdk/anthropic'

const list = value => Array.isArray(value) ? value : []
const label = value => typeof value === 'string' ? value.trim() : ''
const positive = value => Number.isSafeInteger(value) && value > 0

function metadata(row, descriptor, base) {
  const id = row.id
  const model = {
    id, name: label(row.display_name) || label(row.name) || label(descriptor.display_name) || id,
    api: { id, url: base, npm: CHAT },
  }
  // Magpie uses the SDK package names in also to keep the caller's native wire format.
  model.also = [RESPONSES, MESSAGES]
  const context = descriptor.context_window ?? row.context_window
  const output = descriptor.max_output_tokens ?? row.max_output_tokens
  const limit = {}
  if (positive(context)) limit.context = context
  if (positive(output)) limit.output = output
  if (Object.keys(limit).length) model.limit = limit
  if (positive(descriptor.max_context_window) && descriptor.max_context_window > context) {
    model.maxContext = descriptor.max_context_window
  }

  const inputs = list(descriptor.input_modalities ?? row.input_modalities)
  const caps = {}
  if (inputs.length) {
    caps.input = Object.fromEntries(['text', 'image', 'audio', 'file', 'video'].map(k => [k, inputs.includes(k)]))
    caps.attachment = inputs.some(k => k !== 'text')
  }
  const levels = list(descriptor.supported_reasoning_levels ?? row.reasoningEfforts)
    .map(item => label(item?.effort ?? item?.value ?? item))
    .filter(level => /^[a-z][a-z0-9_-]{0,31}$/.test(level))
  if (levels.some(level => level !== 'none')) {
    caps.reasoning = true
    model.variants = Object.fromEntries(levels.map(level => [level, {}]))
  }
  if (descriptor.supports_parallel_tool_calls) caps.toolcall = true
  if (Object.keys(caps).length) model.capabilities = caps
  if (descriptor.supports_search_tool === true) model.searchTool = true
  const tiers = list(descriptor.service_tiers).map(tier => label(tier?.id)).filter(Boolean)
  if (tiers.length) model.serviceTiers = tiers
  return model
}

export async function modelList(read) {
  // Only this list is the union of all groups bound to this key. An empty list is valid.
  const { data } = await read('/models')
  if (!Array.isArray(data) || data.some(row => !label(row?.id))) {
    throw new Error('华龙算力模型列表格式异常，请稍后刷新。')
  }
  return data
}

export async function discoverModels(read, base, signal) {
  const data = await modelList(read)
  if (!data.length) return {}

  // These endpoints supplement the ID list. They must never add a model or supply a price.
  const supplement = path => read(path, 5000).catch(err => {
    signal?.throwIfAborted()
    if (err.signIn === 'expired') throw err
    return {}
  })
  const [manifest, images, videos] = await Promise.all([
    supplement('/models?format=codex'), supplement('/image-models'), supplement('/video-models'),
  ])
  const descriptors = new Map(list(manifest.models).map(m => [m?.slug, m]))
  const media = new Set([...list(images.data), ...list(videos.data)].map(m => m?.id))
  const models = new Map()
  for (const row of data) {
    const id = row.id.trim()
    // System One is a decision-only API. Magpie treats a provider with decide:true
    // as a classifier at refresh time, even when the key only has chat models.
    if (id === 'jev-latest') continue
    if (media.has(id) || models.has(id) || id.includes('*') || /[\x00-\x1f\x7f]/.test(id)) continue
    if (['__proto__', 'constructor', 'prototype'].includes(id)) continue
    models.set(id, metadata({ ...row, id }, descriptors.get(id) ?? {}, base))
  }
  return Object.fromEntries(models)
}
