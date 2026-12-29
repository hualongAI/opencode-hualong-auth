const periods = new Map([['5h', ['5 小时', 18000]], ['1d', ['24 小时', 86400]], ['7d', ['7 天', 604800]]])
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
})
const money = value => value > 0 && value < 0.000001 ? '<$0.000001' : dollars.format(value)
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value))

export function usagePath() {
  // Limit both daily_usage and model_stats to today. The gateway uses Beijing time.
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
  return '/usage?days=1&start_date=' + today
}

// Gateway 'used' is a dollar amount. Magpie 'used' is a percentage.
function addLimit(windows, name, amount, limit, extra = {}) {
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(amount) || amount < 0) return
  windows.push({
    name, amount, limit, unit: 'USD', used: amount / limit * 100,
    display: money(amount) + ' / ' + money(limit), ...extra,
  })
}

function keyLimits(card, u) {
  card.plan = '密钥限额'
  if (validDate(u.expires_at)) card.until = u.expires_at
  if (u.status === 'expired' || (card.until && Date.parse(card.until) <= Date.now())) {
    card.error = '华龙算力密钥已过期，请更换密钥。'
    card.signIn = 'expired'
  }
  if (u.quota) {
    addLimit(card.windows, '总额度', u.quota.used, u.quota.limit)
    if (Number.isFinite(u.quota.remaining)) card.balance = '密钥剩余 ' + money(u.quota.remaining)
  }
  for (const rate of Array.isArray(u.rate_limits) ? u.rate_limits : []) {
    const period = periods.get(rate?.window)
    if (!period) continue
    const [name, span] = period
    const timing = { span }
    // Expired windows can still carry an old window_start. Only trust an explicit reset.
    if (validDate(rate.reset_at)) {
      timing.resetsAt = rate.reset_at
      if (validDate(rate.window_start)) timing.startsAt = rate.window_start
    }
    addLimit(card.windows, name, rate.used, rate.limit, timing)
  }
  if (!card.error && !card.windows.length) card.error = '暂未获取到密钥限额明细。'
}

function subscription(card, u) {
  const sub = u.subscription
  if (validDate(sub.expires_at)) card.until = sub.expires_at
  for (const [field, name] of [['daily', '日额度'], ['weekly', '周额度'], ['monthly', '月额度']]) {
    addLimit(card.windows, name, sub[field + '_usage_usd'], sub[field + '_limit_usd'])
  }
  // -1 means the plan has no periodic limit. The other values are the tightest limit.
  if (u.remaining === -1) card.balance = '无周期限额'
  else if (Number.isFinite(u.remaining) && u.remaining >= 0) card.balance = '本期可用 ' + money(u.remaining)
}

function todaySummary(today) {
  if (!today) return
  const parts = []
  if (Number.isSafeInteger(today.requests)) parts.push(today.requests.toLocaleString('en-US') + ' 次')
  if (Number.isSafeInteger(today.total_tokens)) parts.push(today.total_tokens.toLocaleString('en-US') + ' tokens')
  if (Number.isFinite(today.actual_cost)) parts.push(money(today.actual_cost))
  if (parts.length) return { name: '今日用量', display: parts.join(' · '), aside: true }
}

export function usageCard(u) {
  if (u.isValid === false) return { windows: [], signIn: 'expired', error: '华龙算力密钥已失效。' }
  const card = { plan: u.planName || '华龙算力', windows: [] }
  if (u.mode === 'quota_limited') {
    keyLimits(card, u)
  } else if (u.mode === 'unrestricted' && u.subscription) {
    subscription(card, u)
  } else if (u.mode === 'unrestricted' && Number.isFinite(u.balance)) {
    const balanceText = money(u.balance)
    card.windows.push({ name: '钱包余额', unit: 'USD', balance: Math.max(0, u.balance), balanceText })
  } else if (u.mode === 'unrestricted' && u.planName) {
    card.error = '未返回订阅明细，请在华龙算力核对当前订阅。'
  } else {
    throw new Error('华龙算力用量数据格式异常。')
  }
  const today = todaySummary(u.usage?.today)
  if (today) card.windows.push(today)
  return card
}
