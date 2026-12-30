import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const clientUrl = new URL('../src/client.mjs', import.meta.url)
const KEY = 'synthetic-ASCII-key-0123+/='
const REF = 'HUALONG_API_KEY'
const ok = value => ({ ok: true, value })
const copy = value => JSON.parse(JSON.stringify(value))

function makeReact() {
  let cursor = 0
  const values = []
  const effects = []
  const cleanups = []
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.flat(Infinity).filter(child => child != null && child !== false) } }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next }]
    },
    useId() { cursor++; return 'test-key-input' },
    useSyncExternalStore(_subscribe, snapshot) { cursor++; return snapshot() },
    useEffect(effect) { const index = cursor++; if (!(index in values)) { values[index] = true; effects.push(effect) } },
  }
  return {
    React,
    render(Component, props) {
      cursor = 0
      const tree = Component(props)
      for (const effect of effects.splice(0)) cleanups.push(effect())
      return tree
    },
    unmount() { for (const cleanup of cleanups.splice(0)) cleanup?.() },
  }
}

const visit = (node, predicate) => !node || typeof node !== 'object' ? [] : [
  ...(predicate(node) ? [node] : []),
  ...(node.props?.children ?? []).flatMap(child => visit(child, predicate)),
]
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node)
  : node?.type === 'style' ? '' : (node?.props?.children ?? []).map(text).join(' ')
const inputOf = tree => visit(tree, node => node.type === 'input')[0]
const buttonOf = (tree, label) => visit(tree, node => node.type === 'button' && text(node).trim() === label)[0]

async function fixture({ configured = false, writable = true, discovery, set } = {}) {
  const clipboard = []
  // Read and execute precisely the file under test on each fixture.
  const source = await readFile(clientUrl, 'utf8')
  const hooks = makeReact()
  const registrations = []
  const requires = []
  runInNewContext(source, {
    __ModuleLoader__: { load: registration => registrations.push(registration) },
    localStorage: new Proxy({}, { get() { throw new Error('localStorage accessed') } }),
    sessionStorage: new Proxy({}, { get() { throw new Error('sessionStorage accessed') } }),
    console: new Proxy({}, { get() { throw new Error('console accessed') } }),
    navigator: { clipboard: { async writeText(value) { clipboard.push(value) } } },
  }, { filename: clientUrl.pathname })
  assert.equal(registrations.length, 1)
  const registration = registrations[0]
  const plugin = registration.factory(specifier => { requires.push(specifier); assert.equal(specifier, 'react'); return hooks.React })
  const calls = []
  const events = new Map()
  const ownerCleanups = []
  const info = { configured, writable, source: configured ? 'file' : undefined }
  const credentials = {
    async describe(refs) { calls.push(['describe', refs]); return ok({ [REF]: { ...info } }) },
    async set(ref, value) { calls.push(['set', ref, value]); if (set) return set(ref, value); info.configured = true; info.source = 'file'; return ok(undefined) },
    async unset(ref) { calls.push(['unset', ref]); info.configured = false; info.source = undefined; return ok(undefined) },
  }
  const llm = {
    async discoverModels(...args) { calls.push(['discoverModels', ...args]); return discovery ? discovery(...args) : ok([{ id: 'model-a' }, { id: 'model-b' }]) },
  }
  const subscribe = event => listener => {
    if (!events.has(event)) events.set(event, new Set())
    events.get(event).add(listener)
    return () => events.get(event).delete(listener)
  }
  let row
  let iconRow
  let IconComponent
  let Component
  const ctx = {
    slots: {
      inject(name, callback) { assert.ok(['settings.section', 'settings.section.icon'].includes(name)); callback() },
      register(options, component) {
        if (options.name === 'settings.section.icon') { iconRow = options; IconComponent = component }
        else { row = options; Component = component }
        return () => {}
      },
    },
    remote: { credentials, llm, $on: (event, listener) => subscribe('remote:' + event)(listener) },
    on: subscribe('connection'),
    effect(effect) { ownerCleanups.push(effect()); return () => {} },
  }
  plugin.apply(ctx)
  const injected = row.inject()
  const controller = injected.createController()
  const render = () => hooks.render(Component, injected)
  const start = async () => { controller.start(); await setImmediate() }
  return {
    source, hooks, registration, plugin, requires, row, iconRow, IconComponent, clipboard, calls, info, credentials, llm, controller, render, start,
    emit(event, ...args) { for (const listener of events.get(event) ?? []) listener(...args) },
    count(event) { return events.get(event)?.size ?? 0 },
    dispose() { hooks.unmount(); for (const cleanup of ownerCleanups.splice(0)) cleanup?.() },
  }
}

test('executes the on-disk source as a DSH bundle using only host-shared React', async () => {
  const f = await fixture()
  assert.equal(f.registration.id, 'dsh-hualong')
  assert.deepEqual(f.requires, ['react'])
  assert.deepEqual(copy(f.plugin.inject), ['slots', 'remote', 'remote.credentials', 'remote.llm'])
  assert.equal(f.row.name, 'settings.section')
  assert.equal(f.row.id, 'hualong')
  assert.equal(f.row.label(), '华龙算力')
  assert.equal(f.iconRow.name, 'settings.section.icon')
  assert.equal(f.iconRow.id, 'hualong')
  assert.doesNotMatch(f.source, /(?:^|\n)\s*import\s/m)
  assert.doesNotMatch(f.source, /localStorage|sessionStorage|console\.|fetch\(|node:|react\/jsx/)
  f.dispose()
})

test('imports from disk as native ESM without resolving build or Node modules', async () => {
  const previous = globalThis.__ModuleLoader__
  let registration
  globalThis.__ModuleLoader__ = { load(value) { registration = value } }
  try {
    await import(clientUrl.href + '?native-esm-test')
    assert.equal(registration.id, 'dsh-hualong')
  } finally {
    if (previous === undefined) delete globalThis.__ModuleLoader__
    else globalThis.__ModuleLoader__ = previous
  }
})

test('loads the exact ASCII regex and accepts an ordinary printable ASCII key', async () => {
  const f = await fixture()
  assert.match(f.source, /!\/\^\[\\x21-\\x7e\]\+\$\//)
  await f.start()
  assert.equal(await f.controller.connectAndSave(KEY), true)
  assert.deepEqual(copy(f.calls.filter(call => ['discoverModels', 'set'].includes(call[0]))), [
    ['discoverModels', 'dsh-hualong', { provider: 'hualong-ai', apiKey: KEY }],
    ['set', REF, KEY],
  ])
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  f.dispose()
})

for (const [name, key] of [
  ['empty', ''], ['whitespace only', ' \t\n'], ['internal whitespace', 'abc def'],
  ['line break', 'abc\ndef'], ['non-ASCII', '密钥'], ['control byte', 'abc\u0000def'],
  ['quoted', '\'' + KEY + '\''], ['environment assignment', REF + '=' + KEY], ['authorization header', 'Bearer ' + KEY],
]) {
  test('rejects ' + name + ' before discovery or storage', async () => {
    const f = await fixture()
    await f.start()
    assert.equal(await f.controller.connectAndSave(key), false)
    assert.equal(f.calls.some(call => ['discoverModels', 'set'].includes(call[0])), false)
    assert.ok(f.controller.getSnapshot().error)
    f.dispose()
  })
}

test('does not require a vendor prefix or mistake base64 padding for an environment assignment', async () => {
  const f = await fixture()
  await f.start()
  assert.equal(await f.controller.connectAndSave('ABCD=='), true)
  assert.equal(await f.controller.connectAndSave('opaque-gateway-key'), true)
  f.dispose()
})

test('failed discovery and empty model results never save the supplied key', async () => {
  const f = await fixture({ discovery: async () => ({ ok: false, error: { message: KEY } }) })
  await f.start()
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.equal(f.calls.some(call => call[0] === 'set'), false)
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  f.llm.discoverModels = async (...args) => { f.calls.push(['discoverModels', ...args]); return ok([]) }
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.equal(f.calls.some(call => call[0] === 'set'), false)
  f.dispose()
})

test('does not save if discovery throws or credentials.set refuses', async () => {
  const f = await fixture()
  await f.start()
  f.llm.discoverModels = async () => { throw new Error(KEY) }
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.equal(f.calls.some(call => call[0] === 'set'), false)
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  f.llm.discoverModels = async () => ok([{ id: 'available-model' }])
  f.credentials.set = async () => ({ ok: false, error: { message: KEY } })
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  assert.match(f.controller.getSnapshot().error, /保存失败/)
  f.dispose()
})

test('removes the fixed credential and safely reports an active environment fallback', async () => {
  const f = await fixture({ configured: true })
  await f.start()
  f.credentials.unset = async ref => { f.calls.push(['unset', ref]); f.info.configured = true; f.info.source = 'env'; return ok(undefined) }
  assert.equal(await f.controller.remove(), true)
  assert.deepEqual(copy(f.calls.filter(call => call[0] === 'unset')), [['unset', REF]])
  assert.match(f.controller.getSnapshot().notice, /环境中的凭据仍然生效/)
  f.dispose()
})

test('read-only storage refuses writes and malformed status fails closed', async () => {
  const f = await fixture({ writable: false })
  await f.start()
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.equal(await f.controller.remove(), false)
  assert.equal(f.calls.some(call => ['discoverModels', 'set', 'unset'].includes(call[0])), false)
  f.dispose()

  const malformed = await fixture()
  malformed.credentials.describe = async () => ok({ [REF]: { configured: true } })
  await malformed.start()
  assert.match(malformed.controller.getSnapshot().statusError, /无法读取/)
  assert.equal(await malformed.controller.connectAndSave(KEY), false)
  malformed.dispose()
})

test('redacts all remote error data and thrown values', async () => {
  const f = await fixture({ configured: true })
  await f.start()
  f.llm.discoverModels = async () => ({ ok: false, error: { code: KEY, message: KEY, details: { apiKey: KEY } } })
  assert.equal(await f.controller.connectAndSave(KEY), false)
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  f.credentials.describe = async () => { throw new Error(KEY) }
  await f.controller.refresh()
  assert.ok(!JSON.stringify(f.controller.getSnapshot()).includes(KEY))
  f.dispose()
})

test('renders only the Key field and a single connect-and-save primary action', async () => {
  const f = await fixture()
  f.render()
  await setImmediate()
  const tree = f.render()
  assert.equal(visit(tree, node => ['input', 'select', 'textarea'].includes(node.type)).length, 1)
  assert.equal(inputOf(tree).props.type, 'password')
  assert.ok(buttonOf(tree, '连接并保存'))
  assert.equal(visit(tree, node => node.type === 'button' && text(node).includes('测试')).length, 0)
  f.dispose()
})

test('clears the input only after discovery and storage both succeed', async () => {
  const f = await fixture()
  f.render()
  await setImmediate()
  let tree = f.render()
  inputOf(tree).props.onChange({ target: { value: KEY } })
  tree = f.render()
  visit(tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await setImmediate()
  tree = f.render()
  assert.equal(inputOf(tree).props.value, '')
  assert.match(text(tree), /已连接并保存 Key/)
  assert.ok(!text(tree).includes(KEY))
  assert.deepEqual(copy(f.calls.filter(call => ['discoverModels', 'set'].includes(call[0])).map(call => call[0])), ['discoverModels', 'set'])
  f.dispose()
})

test('retains the draft after failure, redacts error copy, and clears it after retry success', async () => {
  const f = await fixture()
  f.render()
  await setImmediate()
  let tree = f.render()
  inputOf(tree).props.onChange({ target: { value: KEY } })
  f.llm.discoverModels = async () => ({ ok: false, error: { message: KEY } })
  visit(f.render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await setImmediate()
  tree = f.render()
  assert.equal(inputOf(tree).props.value, KEY)
  assert.ok(!text(tree).includes(KEY))
  f.llm.discoverModels = async () => ok([{ id: 'model' }])
  visit(tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await setImmediate()
  tree = f.render()
  assert.equal(inputOf(tree).props.value, '')
  assert.match(text(tree), /已连接并保存/)
  f.dispose()
})

test('credential event refreshes only the matching reference and unmount removes listeners', async () => {
  const f = await fixture()
  await f.start()
  const before = f.calls.length
  f.emit('remote:credentials/reference-updated', 'OTHER_API_KEY')
  await setImmediate()
  assert.equal(f.calls.length, before)
  f.emit('remote:credentials/reference-updated', REF)
  await setImmediate()
  assert.equal(f.calls.length, before + 1)
  f.controller.stop()
  assert.equal(f.count('remote:credentials/reference-updated'), 0)
  assert.equal(f.count('connection'), 0)
  f.dispose()
})

test('the page uses both original logo assets and registers a real brand icon', async () => {
  const f = await fixture()
  const line = f.source.split('\n').find(line => line.trim().startsWith('const BRAND = '))
  const brand = JSON.parse(line.slice(line.indexOf('=') + 1))
  const dark = await readFile(new URL('../assets/hualong-dark.png', import.meta.url))
  const light = await readFile(new URL('../assets/hualong-light.png', import.meta.url))
  assert.equal(brand.dark, 'data:image/png;base64,' + dark.toString('base64'))
  assert.equal(brand.light, 'data:image/png;base64,' + light.toString('base64'))
  assert.ok(f.IconComponent)
  const images = visit(f.render(), node => node.type === 'img')
  assert.equal(images.length, 2)
  assert.equal(images[0].props.width, images[0].props.height)
  f.dispose()
})

test('header logos follow the actual DSH body theme marker rather than preview-only attributes', async () => {
  const css = await readFile(new URL('../src/client.css', import.meta.url), 'utf8')
  assert.ok(css.includes('body:not([data-ds-dark-theme]) .hl-onboard .hl-logo-dark{display:none}'))
  assert.ok(css.includes('body:not([data-ds-dark-theme]) .hl-onboard .hl-logo-light{display:block}'))
  assert.doesNotMatch(css, /\[data-theme=light\]|\.light \.hl-onboard|prefers-color-scheme/)
})

test('sidebar logos use the same DSH marker independently of the settings page styles', async () => {
  const f = await fixture()
  const icon = f.IconComponent()
  const rules = visit(icon, node => node.type === 'style').map(node => node.props.children.join('')).join('')
  assert.ok(rules.includes('body:not([data-ds-dark-theme]) .hl-nav-brand .hl-nav-light{display:block!important}'))
  assert.ok(rules.includes('body:not([data-ds-dark-theme]) .hl-nav-brand .hl-nav-dark{display:none!important}'))
  const images = visit(icon, node => node.type === 'img')
  assert.equal(images.length, 2)
  assert.ok(images.every(node => node.props.width === 20 && node.props.height === 20))
  f.dispose()
})

test('first use shows a three-step guide, a verified Key URL, and no competing removal action', async () => {
  const f = await fixture()
  f.render(); await setImmediate()
  const tree = f.render()
  assert.match(text(tree), /安装插件.*连接 Key.*选择模型/)
  const link = visit(tree, node => node.type === 'a' && node.props.href === 'https://api.hualong-ai.com/keys')[0]
  assert.ok(link)
  assert.equal(link.props.rel, 'noopener noreferrer')
  assert.equal(buttonOf(tree, '移除 Key'), undefined)
  assert.ok(buttonOf(tree, '查看手动安装'))
  f.dispose()
})

test('saved credentials are distinguished from a successfully verified connection', async () => {
  const f = await fixture({ configured: true })
  await f.start()
  assert.equal(f.controller.getSnapshot().configured, true)
  assert.equal(f.controller.getSnapshot().verified, false)
  assert.equal(await f.controller.connectAndSave(KEY), true)
  assert.equal(f.controller.getSnapshot().verified, true)
  assert.match(f.controller.getSnapshot().notice, /已连接并保存/)
  f.emit('remote:credentials/reference-updated', REF)
  await setImmediate()
  assert.equal(f.controller.getSnapshot().verified, false)
  f.dispose()
})

test('installation details copy the correct address and selected Profile command', async () => {
  const f = await fixture()
  let tree = f.render(); await setImmediate()
  buttonOf(tree, '查看手动安装').props.onClick()
  tree = f.render()
  assert.ok(buttonOf(tree, '复制安装地址'))
  assert.match(text(tree), /--profile desktop/)
  await buttonOf(tree, '复制安装地址').props.onClick()
  assert.equal(f.clipboard[0], 'github:hualongAI/opencode-hualong-auth#main&path:/plugins/dsh-hualong')
  buttonOf(tree, '网页版').props.onClick()
  tree = f.render()
  assert.match(text(tree), /--profile web/)
  await buttonOf(tree, '复制终端命令').props.onClick()
  await setImmediate()
  assert.equal(f.clipboard[1], "dsh plugin --profile web add 'github:hualongAI/opencode-hualong-auth#main&path:/plugins/dsh-hualong'")
  assert.match(text(f.render()), /安装命令已复制/)
  f.dispose()
})

test('revealing the typed key is explicit and successful save hides and clears it', async () => {
  const f = await fixture()
  f.render(); await setImmediate()
  let tree = f.render()
  inputOf(tree).props.onChange({ target: { value: KEY } })
  const reveal = visit(tree, node => node.type === 'button' && node.props['aria-label'] === '显示 API Key')[0]
  reveal.props.onClick()
  tree = f.render()
  assert.equal(inputOf(tree).props.type, 'text')
  visit(tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await setImmediate()
  tree = f.render()
  assert.equal(inputOf(tree).props.type, 'password')
  assert.equal(inputOf(tree).props.value, '')
  f.dispose()
})

test('removal requires an explicit confirmation and can be cancelled', async () => {
  const f = await fixture({ configured: true })
  f.render(); await setImmediate()
  let tree = f.render()
  buttonOf(tree, '移除 Key').props.onClick()
  tree = f.render()
  assert.ok(visit(tree, node => node.props.role === 'alertdialog').length)
  assert.equal(f.calls.some(call => call[0] === 'unset'), false)
  buttonOf(tree, '取消').props.onClick()
  assert.equal(visit(f.render(), node => node.props.role === 'alertdialog').length, 0)
  buttonOf(f.render(), '移除 Key').props.onClick()
  tree = f.render()
  await buttonOf(tree, '确认移除').props.onClick()
  await setImmediate()
  assert.equal(f.calls.filter(call => call[0] === 'unset').length, 1)
  assert.equal(f.controller.getSnapshot().verified, false)
  f.dispose()
})
