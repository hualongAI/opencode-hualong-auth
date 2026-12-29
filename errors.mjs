// Never pass through upstream HTML, account details, or an echoed credential.
const reasons = {
  INVALID_API_KEY: '华龙算力 API Key 无效，请重新复制完整密钥后登录。',
  API_KEY_DISABLED: '这把密钥已停用，请在华龙算力启用或更换密钥后登录。',
  API_KEY_EXPIRED: '这把密钥已过期，请更换华龙算力 API Key 后登录。',
  USER_INACTIVE: '华龙算力账号已停用，请联系管理员。',
  USER_NOT_FOUND: '找不到密钥对应的华龙算力账号，请核对密钥。',
  ACCESS_DENIED: '当前网络不在密钥允许的范围内，请检查 IP 白名单。',
  GROUP_NOT_ALLOWED: '当前账号无权使用该分组，请更换密钥绑定的分组。',
  GROUP_DISABLED: '密钥绑定的分组已停用，请更换分组。',
  GROUP_DELETED: '密钥绑定的分组已删除，请重新绑定分组。',
  SUBSCRIPTION_NOT_FOUND: '当前分组没有有效订阅，请核对套餐或更换分组。',
  SUBSCRIPTION_INVALID: '当前订阅不可用，请在华龙算力核对套餐状态。',
  INSUFFICIENT_BALANCE: '华龙算力钱包余额不足，请充值后再试。',
  INSUFFICIENT_QUOTA: '华龙算力可用额度不足，请检查密钥限额和订阅。',
  API_KEY_QUOTA_EXHAUSTED: '密钥额度已用完，请在华龙算力调整限额或更换密钥。',
  USAGE_LIMIT_EXCEEDED: '本期额度已用完，请查看用量卡片，待额度重置后再试。',
  INVALID_AUTH_RATE_LIMITED: '登录失败次数过多，请稍后核对密钥再试。',
  MODEL_NOT_FOUND: '当前密钥无法使用这个模型，请刷新模型列表后重新选择。',
  CONTEXT_LENGTH_EXCEEDED: '对话超出模型的上下文长度，请缩短内容或新建对话。',
}
const byStatus = {
  400: '华龙算力无法处理这次请求，请检查模型及参数。',
  401: reasons.INVALID_API_KEY,
  402: '请在华龙算力检查余额或订阅后重试。',
  403: '请求被拒绝，请检查华龙算力分组权限、网络限制和订阅。',
  404: '未找到对应的模型或接口，请刷新模型列表并核对所选协议。',
  408: '华龙算力请求超时，请稍后重试。',
  413: '请求内容过大，请缩短对话或减小附件后重试。',
  429: '请求过于频繁，请稍后再试。',
}

// These exact gateway errors occur after authentication. Let users see their
// balance or quota even if billing currently prevents model discovery.
const billingStops = new Map([
  ['INSUFFICIENT_BALANCE', 403], ['API_KEY_QUOTA_EXHAUSTED', 429], ['USAGE_LIMIT_EXCEEDED', 429],
])
const authFailures = new Set(['INVALID_API_KEY', 'API_KEY_EXPIRED', 'API_KEY_DISABLED', 'USER_INACTIVE', 'USER_NOT_FOUND'])

// Bound the time and bytes spent inspecting an error, including non-JSON replies.
async function errorBody(response, signal) {
  if (!response.body) return
  const reader = response.body.getReader()
  const cancel = () => { reader.cancel().catch(() => {}) }
  const timer = setTimeout(cancel, 2000)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const decoder = new TextDecoder()
    let text = '', remaining = 16384
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      remaining -= value.byteLength
      if (remaining < 0) { cancel(); return }
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    // Fall back to the HTTP status when the payload is not usable.
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export async function httpError(response, signal) {
  signal?.throwIfAborted()
  const { status } = response
  const body = await errorBody(response, signal)
  signal?.throwIfAborted()
  const raw = body?.code ?? body?.error?.code ?? body?.error?.type
  let code = status < 500 && typeof raw === 'string' ? raw.toUpperCase() : ''
  // Magpie treats a model-only 401 differently from a rejected credential.
  if (status === 401 && !authFailures.has(code)) {
    const detail = body?.error?.message ?? body?.message
    const message = typeof detail === 'string' ? detail : ''
    const model = code === 'MODEL_NOT_FOUND' || /model.{0,80}(not (found|available|supported)|unavailable)|模型.{0,30}(不支持|不可用|不存在)/i.test(message)
    const credential = /token|key|session|登录|密钥|令牌/i.test(code + ' ' + message)
    code = model && !credential ? 'MODEL_NOT_FOUND' : 'INVALID_API_KEY'
  }
  const known = Object.hasOwn(reasons, code)
  const reason = known ? reasons[code] : byStatus[status] ?? '华龙算力暂时无法处理请求，请稍后重试。'
  return Object.assign(new Error(reason + ' (HTTP ' + status + ')'), {
    signIn: authFailures.has(code) ? 'expired' : 'kept',
    code: known ? code.toLowerCase() : undefined,
    billingOnly: body?.code === code && billingStops.get(code) === status,
  })
}

export function networkError(signal, timeout) {
  signal?.throwIfAborted()
  return new Error(timeout ? '连接华龙算力超时，请稍后再试。' : '连接华龙算力失败，请检查网络或代理后重试。')
}

// Match the requested wire format. The original content length, encoding and
// any private upstream headers no longer apply to this new response.
export async function errorResponse(response, messages, signal) {
  const { status } = response
  const { message, signIn, code } = await httpError(response, signal)
  const headers = new Headers({ 'x-magpie-sign-in': signIn })
  for (const [name, value] of response.headers) {
    if (name === 'retry-after' && (/^\d+$/.test(value) || /^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(value))) {
      headers.set(name, value)
    }
    if (/^(?:x-)?ratelimit-(?:limit|remaining|reset)(?:-requests|-tokens)?$/.test(name) && /^[\d.smhd]+$/.test(value)) {
      headers.set(name, value)
    }
  }
  const type = signIn === 'expired' ? 'authentication_error' : ({
    400: 'invalid_request_error', 403: 'permission_error', 404: 'not_found_error',
    413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error',
  })[status] ?? 'api_error'
  const body = messages ? { type: 'error', error: { type, message } }
    : { error: { message, type: code === 'insufficient_quota' ? code : type, code: code ?? null, param: null } }
  return Response.json(body, { status, headers })
}
