    function Icon({ name, className = '', ...props }) {
      const url = BRAND.icons[name]
      return h('span', {
        className: 'hl-icon ' + className, 'aria-hidden': true,
        style: { maskImage: 'url("' + url + '")', WebkitMaskImage: 'url("' + url + '")' }, ...props,
      })
    }

    function logo() {
      return h('span', { 'aria-hidden': true },
        h('img', { className: 'hl-logo hl-logo-dark', src: BRAND.dark, alt: '', width: 64, height: 64 }),
        h('img', { className: 'hl-logo hl-logo-light', src: BRAND.light, alt: '', width: 64, height: 64 }))
    }

    function BrandNavIcon() {
      const style = { display: 'block', borderRadius: 5, objectFit: 'contain' }
      return h('span', { className: 'hl-nav-brand', 'aria-hidden': true },
        h('style', null, '.hl-nav-brand .hl-nav-light{display:none!important}body:not([data-ds-dark-theme]) .hl-nav-brand .hl-nav-light{display:block!important}body:not([data-ds-dark-theme]) .hl-nav-brand .hl-nav-dark{display:none!important}'),
        h('img', { className: 'hl-nav-dark', src: BRAND.dark, alt: '', width: 20, height: 20, style }),
        h('img', { className: 'hl-nav-light', src: BRAND.light, alt: '', width: 20, height: 20, style }))
    }

    const INSTALL_SPEC = 'github:hualongAI/opencode-hualong-auth#main&path:/plugins/dsh-hualong'
    const GUIDE_URL = 'https://github.com/hualongAI/opencode-hualong-auth/tree/main/plugins/dsh-hualong'
    const KEY_URL = 'https://api.hualong-ai.com/keys'
    const outside = (label, href, extra = {}) => h('a', {
      className: 'hl-link', href, target: '_blank', rel: 'noopener noreferrer', ...extra,
    }, label, h(Icon, { name: 'arrow-square-out' }))

    function HuaLongSettings({ createController: makeController }) {
      const [controller] = React.useState(makeController)
      const [draft, setDraft] = React.useState('')
      const [showKey, setShowKey] = React.useState(false)
      const [showInstall, setShowInstall] = React.useState(false)
      const [profile, setProfile] = React.useState('desktop')
      const [copyFeedback, setCopyFeedback] = React.useState('')
      const [confirmRemove, setConfirmRemove] = React.useState(false)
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
        if (ok) { setDraft(value => value === submitted ? '' : value); setShowKey(false); setConfirmRemove(false) }
      }
      const copyInstall = async command => {
        try {
          await navigator.clipboard.writeText(command ? 'dsh plugin --profile ' + profile + " add '" + INSTALL_SPEC + "'" : INSTALL_SPEC)
          setCopyFeedback(command ? '安装命令已复制' : 'GitHub 安装地址已复制')
        } catch { setCopyFeedback('未能访问剪贴板，请选中下方内容复制。') }
      }
      const openInstall = () => { setShowInstall(value => !value); setCopyFeedback('') }
      const status = state.loading ? '正在读取 Key 状态'
        : state.verified ? '连接已验证'
          : state.configured ? 'Key 已保存，本次尚未验证' : '尚未配置 API Key'
      const currentStep = state.verified ? 2 : 1
      const steps = [
        { title: '安装插件', detail: '插件 → 添加插件' },
        { title: '连接 Key', detail: '在本页填写 API Key' },
        { title: '选择模型', detail: '新会话 → 模型选择器' },
      ]
      return h('section', { className: 'hl-onboard', 'aria-label': 'HuaLong 华龙算力' },
        h('style', null, UI_CSS),
        h('header', { className: 'hl-brand' }, logo(),
          h('div', { className: 'hl-brand-copy' },
            h('h2', null, 'HuaLong 华龙算力'),
            h('p', { className: 'hl-intro' }, '一把华龙 Key，在 DSH 中对话、编程和使用工具。'))),
        h('ol', { className: 'hl-steps', 'aria-label': '开始使用的三个步骤' }, ...steps.map((step, index) =>
          h('li', { key: step.title, className: 'hl-step' + (index < currentStep ? ' is-done' : index === currentStep ? ' is-current' : ''),
            ...(index === currentStep ? { 'aria-current': 'step' } : {}),
          },
          h('span', { className: 'hl-step-number', 'aria-hidden': true }, index < currentStep ? h(Icon, { name: 'check' }) : index + 1),
          h('span', { className: 'hl-step-title' }, step.title),
          h('span', { className: 'hl-step-detail' }, step.detail),
          index === 0 ? h('button', { type: 'button', className: 'hl-step-action', 'aria-expanded': showInstall,
            'aria-controls': fieldId + '-install', onClick: openInstall,
          }, '安装方法', h(Icon, { name: 'caret-right' })) : null))),
        h('div', { className: 'hl-content' },
          h('div', { className: 'hl-connection' },
            h('h3', { className: 'hl-section-title' }, state.configured ? '管理你的华龙连接' : '连接你的华龙账户'),
            h('p', { className: 'hl-description' }, '服务地址与模型目录将自动配置。'),
            h('form', { onSubmit(event) { event.preventDefault(); if (!busy && writable && keyReady) void invoke('connect') } },
              h('div', { className: 'hl-field' },
                h('div', { className: 'hl-label-row' }, h('label', { htmlFor: fieldId }, 'API Key'),
                  h('span', { className: 'hl-state' + (state.verified ? ' is-verified' : ''), role: 'status', 'aria-live': 'polite' },
                    h(Icon, { name: state.verified ? 'shield-check' : 'lock-key' }), status)),
                h('div', { className: 'hl-input-wrap' },
                  h('input', {
                    id: fieldId, className: 'hl-key-input', type: showKey ? 'text' : 'password', value: draft,
                    autoComplete: 'new-password', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false,
                    disabled: busy, placeholder: state.configured ? '粘贴新的华龙 API Key 以替换' : '粘贴你的华龙 API Key',
                    'aria-invalid': Boolean(localError), 'aria-describedby': fieldId + '-help' + (localError ? ' ' + fieldId + '-error' : ''),
                    onChange(event) { setDraft(event.target.value); controller.clearFeedback() },
                  }),
                  h('button', { type: 'button', className: 'hl-visibility', 'aria-label': showKey ? '隐藏 API Key' : '显示 API Key',
                    'aria-pressed': showKey, disabled: busy, onClick() { setShowKey(value => !value) },
                  }, h(Icon, { name: showKey ? 'eye-slash' : 'eye' })))),
              localError ? h('p', { id: fieldId + '-error', role: 'alert', className: 'hl-feedback hl-error' }, localError) : null,
              h('button', { type: 'submit', className: 'hl-primary', disabled: busy || !writable || !keyReady },
                state.busy === 'connect' ? '正在验证 Key…' : state.busy === 'save' ? '正在保存…' : '连接并保存'),
              h('p', { id: fieldId + '-help', className: 'hl-hint' }, h(Icon, { name: 'lock-key' }),
                state.configured ? '新 Key 验证通过后才会替换当前配置。' : '验证通过后保存到 DSH 凭据存储。')),
            state.notice ? h('p', { role: 'status', 'aria-live': 'polite', className: 'hl-feedback' }, state.notice) : null,
            state.error ? h('p', { role: 'alert', className: 'hl-feedback hl-error' }, state.error) : null,
            state.statusError ? h('p', { role: 'alert', className: 'hl-feedback hl-error' }, state.statusError) : null,
            !state.loading && !state.writable && !state.statusError
              ? h('p', { className: 'hl-feedback hl-error' }, '当前凭据存储只读，暂时无法保存或移除 Key。') : null,
            h('div', { className: 'hl-management' },
              h('button', { type: 'button', className: 'hl-text-button', disabled: busy || state.loading,
                onClick() { void controller.refresh() },
              }, h(Icon, { name: 'arrow-clockwise' }), '刷新状态'),
              state.configured ? h('button', { type: 'button', className: 'hl-text-button hl-danger', disabled: busy || !writable,
                onClick() { setConfirmRemove(true) },
              }, h(Icon, { name: 'trash' }), '移除 Key') : null),
            confirmRemove ? h('div', { className: 'hl-remove-confirm', role: 'alertdialog', 'aria-label': '确认移除 API Key' },
              h('strong', null, '移除这台设备保存的 Key？'),
              h('p', null, '不会停用华龙控制台中的 Key。移除后可重新连接。'),
              h('button', { type: 'button', className: 'hl-copy hl-danger', disabled: busy, onClick() { void invoke('remove') } }, state.busy === 'remove' ? '正在移除…' : '确认移除'),
              h('button', { type: 'button', className: 'hl-copy', disabled: busy, onClick() { setConfirmRemove(false) } }, '取消')) : null),
          h('aside', { className: 'hl-guide', 'aria-label': 'Key 与模型使用帮助' },
            h('div', null,
              h('h3', null, '还没有 Key？'),
              h('p', null, '前往华龙控制台注册，创建一把绑定分组的 API Key。'),
              outside('获取 API Key', KEY_URL)),
            h('hr'),
            h('div', null,
              h('h3', null, '连接成功后'),
              h('ol', null,
                h('li', null, '回到新会话'),
                h('li', null, '打开模型选择器'),
                h('li', null, '选择 HuaLong 下的模型'))))),
        h('div', { className: 'hl-help' }, h(Icon, { name: 'info' }),
          h('div', { className: 'hl-help-copy' },
            h('h3', null, '安装入口在哪里？'),
            h('p', null, 'DSH 左侧「插件」→ 右上角「添加插件」'),
            h('p', null, '也可以使用 GitHub 地址手动安装到其他设备。')),
          h('button', { type: 'button', className: 'hl-help-action', onClick: openInstall,
            'aria-expanded': showInstall, 'aria-controls': fieldId + '-install',
          }, showInstall ? '收起安装方法' : '查看手动安装', h(Icon, { name: 'copy' }))),
        showInstall ? h('section', { className: 'hl-install', id: fieldId + '-install', 'aria-label': '手动安装方法' },
          h('div', { className: 'hl-install-title' }, h('h3', null, '通过 GitHub 安装 HuaLong'),
            h('button', { type: 'button', className: 'hl-icon-button', 'aria-label': '收起安装方法', onClick: openInstall }, h(Icon, { name: 'x' }))),
          h('p', null, '在「插件 → 添加插件」中粘贴以下地址。已经打开本页的设备无需重复安装。'),
          h('code', null, INSTALL_SPEC),
          h('div', { className: 'hl-install-tools' },
            h('button', { type: 'button', className: 'hl-copy', onClick() { void copyInstall(false) } }, h(Icon, { name: 'copy' }), '复制安装地址'),
            outside('查看完整安装说明', GUIDE_URL)),
          h('div', { className: 'hl-profile', role: 'group', 'aria-label': '安装到哪个 DSH Profile' },
            ...[['desktop', '桌面版'], ['web', '网页版']].map(([value, label]) => h('button', {
              key: value, type: 'button', 'aria-pressed': profile === value, onClick() { setProfile(value); setCopyFeedback('') },
            }, label))),
          h('code', null, 'dsh plugin --profile ' + profile + " add '" + INSTALL_SPEC + "'"),
          h('button', { type: 'button', className: 'hl-copy', onClick() { void copyInstall(true) } }, h(Icon, { name: 'copy' }), '复制终端命令'),
          copyFeedback ? h('p', { className: 'hl-copy-feedback', role: 'status' }, copyFeedback) : null) : null,
        h('p', { className: 'hl-footer' }, h(Icon, { name: 'shield-check' }),
          '仅向 api.hualong-ai.com 发送授权请求 · 插件不额外保存对话'))
    }

    return {
      inject: ['slots', 'remote', 'remote.credentials', 'remote.llm'],
      apply(ctx) {
        const controllers = new Set()
        ctx.effect(() => () => { for (const controller of controllers) controller.stop() })
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'hualong', order: 11, label: () => '华龙算力',
          inject: () => ({
            createController: () => createController(ctx, controller => controllers.add(controller), controller => controllers.delete(controller)),
          }),
        }, HuaLongSettings))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'hualong',
        }, BrandNavIcon))
      },
    }
  },
})
