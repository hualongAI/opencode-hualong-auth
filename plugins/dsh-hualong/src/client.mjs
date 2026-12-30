/*
 * DSH 0.3.0-rc.5 loads ./client as a classic script, even with a .mjs suffix.
 * This file is also valid native ESM. Keep it self-contained without imports,
 * JSX, a build step, or a second React instance. The factory id must equal the
 * package name. See the bundled dsh-doc/templates/decoration/client.js.
 */
globalThis.__ModuleLoader__.load({
  id: 'dsh-hualong',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const KEY_REF = 'HUALONG_API_KEY'
    const SETTINGS_NS = 'dsh-hualong'
    const PROVIDER = 'hualong-ai'

    function validateKey(raw) {
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (!value) return { error: '请先输入 API Key。' }
      const quote = value[0]
      const quoted = ['"', "'", '`'].includes(quote) && value.endsWith(quote)
      if (!/^[\x21-\x7e]+$/.test(value) || quoted || /^[A-Z][A-Z0-9_]*=[^=]/.test(value)) {
        return { error: '请粘贴原始 API Key，去掉引号、变量名和内部空白。' }
      }
      return { value }
    }

    // Never display a remote message, code, masked preview, model id, or thrown
    // exception. Any of them could contain the submitted credential.
    function safeError(action, response) {
      const code = response?.error?.code
      if (code === 'gateway/forbidden' || code === 'gateway/unauthorized') {
        return '当前连接没有操作权限，请重新连接后重试。'
      }
      return {
        status: '暂时无法读取 Key 状态，请刷新或重新连接后重试。',
        save: '保存失败，请确认凭据存储可写后重试。',
        remove: '移除失败，请确认凭据存储可写后重试。',
        connect: '连接失败，请核对 Key、模型权限或稍后重试。Key 未保存。',
      }[action]
    }

    function createController(ctx, started, stopped) {
      let active = false
      let lifetime = 0
      let readVersion = 0
      let disposers = []
      const listeners = new Set()
      let state = Object.freeze({
        loading: true, configured: null, writable: false, source: null,
        busy: null, error: null, statusError: null, notice: null,
      })
      const publish = patch => {
        if (!active) return
        state = Object.freeze({ ...state, ...patch })
        for (const listener of listeners) listener()
      }
      const current = stamp => active && lifetime === stamp
      const controller = {
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        clearFeedback() { publish({ error: null, notice: null }) },
        async refresh() {
          if (!active) return false
          const stamp = lifetime
          const version = ++readVersion
          publish({ loading: true })
          try {
            const response = await ctx.remote.credentials.describe([KEY_REF])
            if (!current(stamp) || version !== readVersion) return false
            const info = response?.ok === true ? response.value?.[KEY_REF] : undefined
            if (typeof info?.configured !== 'boolean' || typeof info.writable !== 'boolean') {
              publish({ loading: false, statusError: safeError('status', response) })
              return false
            }
            const sources = ['file', 'env', 'project-env', 'user-env']
            publish({
              loading: false, configured: info.configured, writable: info.writable,
              source: sources.includes(info.source) ? info.source : null, statusError: null,
            })
            return true
          } catch {
            if (current(stamp) && version === readVersion) {
              publish({ loading: false, statusError: safeError('status') })
            }
            return false
          }
        },
        start() {
          if (active) return () => {}
          active = true
          lifetime++
          started(controller)
          const changed = ref => { if (ref === KEY_REF) void controller.refresh() }
          try {
            disposers.push(ctx.remote.$on('credentials/reference-updated', changed))
            disposers.push(ctx.on('connection/reset', () => {
              // Do not save a key validated against a previous Host connection.
              lifetime++
              publish({ busy: null, configured: null, writable: false, source: null, error: null, notice: null })
              void controller.refresh()
            }))
          } catch {
            // A partial subscription still belongs to this mounted instance.
            publish({ statusError: safeError('status') })
          }
          void controller.refresh()
          return controller.stop
        },
        stop() {
          if (!active) return
          active = false
          lifetime++
          readVersion++
          for (const dispose of disposers.splice(0)) {
            try { dispose?.() } catch { /* No remote diagnostics leave this page. */ }
          }
          // StrictMode can mount the same controller again after its cleanup.
          state = Object.freeze({ ...state, busy: null, loading: true })
          stopped(controller)
        },
        connectAndSave: raw => run('connect', raw),
        remove: () => run('remove'),
      }

      async function run(action, raw) {
        if (!active || state.busy !== null) return false
        if (state.loading || state.writable !== true || state.statusError) {
          publish({ error: '请先刷新状态，并确认凭据存储可写。', notice: null })
          return false
        }
        const checked = action === 'remove' ? {} : validateKey(raw)
        if (checked.error) {
          publish({ error: checked.error, notice: null })
          return false
        }
        const stamp = lifetime
        readVersion++
        publish({ busy: action, loading: false, error: null, notice: null })
        let phase = action
        try {
          let modelCount = 0
          if (action === 'connect') {
            const discovery = await ctx.remote.llm.discoverModels(SETTINGS_NS, { provider: PROVIDER, apiKey: checked.value })
            if (!current(stamp)) return false
            if (discovery?.ok !== true) {
              publish({ error: safeError('connect', discovery) })
              return false
            }
            const models = Array.isArray(discovery.value)
              ? discovery.value.filter(model => typeof model?.id === 'string' && model.id.length > 0) : []
            if (models.length === 0) {
              publish({ error: '服务未返回可用模型，请确认 Key 的模型权限。Key 未保存。' })
              return false
            }
            modelCount = models.length
            phase = 'save'
            publish({ busy: 'save' })
          }
          const response = action === 'connect'
            ? await ctx.remote.credentials.set(KEY_REF, checked.value)
            : await ctx.remote.credentials.unset(KEY_REF)
          if (!current(stamp)) return false
          if (response?.ok !== true) {
            publish({ error: safeError(phase, response) })
            return false
          }
          // A committed write stays successful if only its status refresh fails.
          publish(action === 'connect'
            ? { configured: true, source: null, notice: '已连接并保存 Key，可用模型 ' + modelCount + ' 个，下一次请求生效。' }
            : { configured: null, source: null, notice: '已移除本地保存的 Key。' })
          const refreshed = await controller.refresh()
          if (!current(stamp)) return false
          if (action === 'remove' && refreshed && state.configured) {
            publish({ notice: '已移除本地保存的 Key，环境中的凭据仍然生效。' })
          }
          return true
        } catch {
          if (current(stamp)) publish({ error: safeError(phase) })
          return false
        } finally {
          if (current(stamp)) publish({ busy: null })
        }
      }
      return controller
    }

    const styles = {
      page: { maxWidth: 560, display: 'grid', gap: 16, color: 'var(--dsw-alias-label-primary, inherit)' },
      title: { margin: 0, fontSize: 20, fontWeight: 600 },
      text: { margin: 0, lineHeight: 1.6 },
      muted: { margin: 0, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, inherit)' },
      field: { display: 'grid', gap: 8 },
      input: {
        boxSizing: 'border-box', width: '100%', minHeight: 40, padding: '8px 12px',
        font: 'inherit', color: 'inherit', background: 'var(--dsw-alias-bg-layer-1, transparent)',
        border: '1px solid var(--dsw-alias-border-l4, currentColor)', borderRadius: 8,
      },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8 },
      button: {
        minHeight: 40, padding: '8px 14px', font: 'inherit', color: 'inherit',
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        border: '1px solid var(--dsw-alias-border-l4, currentColor)', borderRadius: 8,
      },
      error: { margin: 0, lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary, #c33)' },
    }

    function HuaLongSettings({ createController: makeController }) {
      const [controller] = React.useState(makeController)
      const [draft, setDraft] = React.useState('')
      const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
      const fieldId = React.useId()
      React.useEffect(() => controller.start(), [controller])
      const localError = draft.length > 0 ? validateKey(draft).error : undefined
      const busy = state.busy !== null
      const writable = state.writable === true && !state.loading && !state.statusError
      const keyReady = draft.trim().length > 0 && !localError
      const invoke = async action => {
        const submitted = draft
        const ok = action === 'connect' ? await controller.connectAndSave(submitted) : await controller.remove()
        if (ok) setDraft(value => value === submitted ? '' : value)
      }
      const sources = { file: '本地凭据存储', env: '启动环境', 'project-env': '项目环境', 'user-env': '用户环境' }
      const status = state.loading ? '正在读取 Key 状态…'
        : state.configured === true ? '已配置 API Key'
          : state.configured === false ? '尚未配置 API Key' : 'Key 状态未知'
      const button = (text, props) => h('button', { type: 'button', style: styles.button, ...props }, text)
      return h('section', { 'aria-label': 'HuaLong', style: styles.page },
        h('h2', { style: styles.title }, 'HuaLong 华龙算力'),
        h('p', { style: styles.muted }, '只需填写华龙 API Key。服务地址、提供商和模型由插件自动配置。'),
        h('div', { role: 'status', 'aria-live': 'polite' },
          h('p', { style: styles.text }, status),
          state.configured && state.source ? h('p', { style: styles.muted }, `凭据来源为${sources[state.source]}`) : null,
          !state.loading && state.writable === false && !state.statusError
            ? h('p', { style: styles.muted }, '当前凭据存储只读，连接并保存和移除暂不可用。') : null),
        h('form', {
          style: styles.field,
          onSubmit(event) { event.preventDefault(); void invoke('connect') },
        },
        h('label', { htmlFor: fieldId }, 'API Key'),
        h('input', {
          id: fieldId, type: 'password', value: draft, style: styles.input,
          autoComplete: 'new-password', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false,
          disabled: busy, placeholder: state.configured ? '输入新的 Key 可替换已保存的 Key' : '粘贴华龙 API Key',
          'aria-invalid': Boolean(localError), 'aria-describedby': `${fieldId}-help${localError ? ` ${fieldId}-error` : ''}`,
          onChange(event) { setDraft(event.target.value); controller.clearFeedback() },
        }),
        h('p', { id: `${fieldId}-help`, style: styles.muted }, '连接时先验证 Key 和模型权限，通过后保存到宿主凭据存储。成功后清空输入，失败时保留以便修改。'),
        localError ? h('p', { id: `${fieldId}-error`, role: 'alert', style: styles.error }, localError) : null,
        h('div', { style: styles.actions },
          button(state.busy === 'connect' ? '正在验证…' : state.busy === 'save' ? '正在保存…' : '连接并保存', { type: 'submit', disabled: busy || !writable || !keyReady }),
          button(state.busy === 'remove' ? '正在移除…' : '移除已保存的 Key', { disabled: busy || !writable || state.configured !== true, onClick() { void invoke('remove') } }),
          button('刷新状态', { disabled: busy || state.loading, onClick() { void controller.refresh() } }))),
        state.notice ? h('p', { role: 'status', 'aria-live': 'polite', style: styles.text }, state.notice) : null,
        state.error ? h('p', { role: 'alert', style: styles.error }, state.error) : null,
        state.statusError ? h('p', { role: 'alert', style: styles.error }, state.statusError) : null)
    }

    return {
      inject: ['slots', 'remote', 'remote.credentials', 'remote.llm'],
      apply(ctx) {
        const controllers = new Set()
        ctx.effect(() => () => { for (const controller of controllers) controller.stop() })
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'hualong', order: 11, label: () => 'HuaLong',
          inject: () => ({
            createController: () => createController(ctx, controller => controllers.add(controller), controller => controllers.delete(controller)),
          }),
        }, HuaLongSettings))
      },
    }
  },
})
