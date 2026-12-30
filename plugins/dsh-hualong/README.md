# HuaLong 华龙算力 · DeepSeek Harness 插件

用一把华龙 API Key，在 DeepSeek Harness 中对话、编程和调用函数工具。插件自动配置服务地址，并读取当前 Key 可见的文本模型。

## 安装

在 DSH 左侧打开「插件」，选择右上角「添加插件」，使用 GitHub 安装地址。安装完成后按宿主提示重新加载。

~~~text
github:hualongAI/opencode-hualong-auth#main&path:/plugins/dsh-hualong
~~~

### 桌面版终端安装

~~~bash
dsh plugin --profile desktop add 'https://github.com/hualongAI/opencode-hualong-auth/releases/download/dsh-hualong-v0.1.1/dsh-hualong-0.1.1.tgz'
~~~

macOS 桌面应用自带 CLI，也可直接运行下面这条命令。

~~~bash
'/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh' plugin --profile desktop add 'https://github.com/hualongAI/opencode-hualong-auth/releases/download/dsh-hualong-v0.1.1/dsh-hualong-0.1.1.tgz'
~~~

网页版将 desktop 替换为 web。自定义 Profile 使用对应名称。桌面版和网页版的 Profile 相互独立。

## 连接与使用

1. 打开「设置 → 华龙算力」。
2. 前往 [华龙控制台的 API Key 页面](https://api.hualong-ai.com/keys)，注册或登录后创建一把绑定目标分组的 Key。
3. 在插件页面粘贴 Key，点击「连接并保存」。验证通过后才会保存，失败时保留当前配置。
4. 回到新会话，在模型选择器中选择 HuaLong，再选择当前 Key 可用的模型。

无需填写 Base URL、环境变量名或模型清单。安装不会修改 DSH 原有默认模型。

## 界面与安全

- 三步引导展示安装、连接和选择模型的位置，内含可复制的安装地址及桌面版、网页版命令。
- 页头和侧栏按 DSH 当前主题切换深浅色 Logo。
- 明确区分「Key 已保存」和「连接已验证」。保存成功后清空输入，移除凭据前再次确认。
- Key 通过 DSH 自带凭据服务管理，具体存储及保护方式由宿主决定。插件不额外写入明文配置或浏览器本地存储。
- 请求只发送到 https://api.hualong-ai.com/v1，不跟随重定向，不携带 Cookie。错误正文会被脱敏。

## 能力与兼容范围

- 当前提供文本输入、流式输出、多轮函数工具调用、推理档位及 DSH 输出上限。
- 支持 DSH 0.3.0-rc.5 及其后续 0.3 正式版、0.4.0-rc.2 及其后续 0.4 正式版。已在两个标记版本的官方运行时包上测试，并在 0.4.0-rc.2 桌面应用中验证深浅主题。
- 使用 Chat Completions 协议，厂商协议转换由华龙后端负责。
- 模型目录可见不保证每次调用成功，仍受权限、额度、上游账号和客户端准入策略影响。
- 暂未实现图片输入、图片或视频生成、余额及费用卡片。

## 更新和卸载

安装新版本会保留现有 DSH 凭据。若需要移除 Key，先在「设置 → 华龙算力」点击「移除 Key」。卸载插件不会自动销毁宿主管理的共享凭据。

更新与回退均可安装对应 GitHub Release 中的固定版本包。

## 开发

~~~bash
npm install --ignore-scripts --legacy-peer-deps
npm run build:client
npm run check
npm pack --dry-run --ignore-scripts
~~~

客户端布局源文件为 scripts/client-view.inc，样式为 src/client.css。构建命令把原图、图标和样式嵌入 src/client.mjs，分发版无需安装构建脚本。

自动化测试使用合成 Key 和响应，不会执行付费推理。测试记录见 [VALIDATION.md](VALIDATION.md)，更新记录见 [CHANGELOG.md](CHANGELOG.md)，网络和数据说明见 [PRIVACY.md](PRIVACY.md)。

## 许可

MIT。Phosphor 图标保留上游许可，详见 THIRD_PARTY_NOTICES.md。
