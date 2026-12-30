# HuaLong 华龙算力 DSH 插件

安装后只填写华龙 API Key，插件自动读取该 Key 的模型目录，并向 DeepSeek Harness 提供文本对话和函数工具调用。

插件代码位于华龙算力现有插件仓库的独立子目录，可从 GitHub 安装。npm 发布是可选项，市场目录 PR 会单独提交。

## 使用流程

1. 安装并启用插件。
2. 打开设置中的 HuaLong 页面，粘贴华龙 API Key，点击连接。
3. 从模型选择器选择 HuaLong 下面的模型，再开始对话。

无需填写 Base URL、协议、环境变量名或模型列表。插件不会改变 DSH 原有默认 Provider 和模型。

## 从 GitHub 安装

以下 PROFILE 应替换为自己的目标 Profile。测试时使用独立 Profile。

~~~bash
dsh plugin --profile PROFILE add "github:hualongAI/opencode-hualong-auth#main&path:/plugins/dsh-hualong"
~~~

DSH 桌面版和 Web 版的 Profile 相互独立，应在实际使用的 Profile 安装。包中已包含原生 ESM 成品，无安装构建脚本。

## 当前能力和限制

- 动态目录、Key 变更失效、文本流式响应和多轮函数工具调用。
- 使用 DSH 输出上限，并在模型未公布参数清单时通过标准 Chat Completions 字段传递 max_tokens。
- 只向固定华龙 API 地址发请求，阻断重定向，错误正文脱敏。
- 首版声明文本输入，图片输入及图片、视频生成尚未实现。
- 使用 Chat Completions，具体厂商协议桥接由华龙后端负责。
- 目录可见不保证上游当前可用，分组权限、渠道和客户端准入仍由后端判断。
- 不展示猜测的价格、余额或用量。余额和实际费用卡片留待后续实现。
- 仓库许可证沿用华龙算力现有插件项目的 MIT 许可证。

## 开发验证

~~~bash
npm install --ignore-scripts --legacy-peer-deps
npm test
npm run check
npm pack --dry-run --ignore-scripts
~~~

测试只使用合成 Key、合成上游响应和本地 DSH 运行时，不会发起付费模型请求。

## 停用和移除

在 DSH 插件管理中停用或卸载 HuaLong。若需要同时移除 Key，先在 HuaLong 设置页点击移除。卸载不自动删除 DSH 管理的共享凭据。

网络与数据行为见 PRIVACY.md。
