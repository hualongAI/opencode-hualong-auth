# HuaLong DSH 插件执行计划

## 目标和边界

用户从市场安装插件后，在 HuaLong 设置页填写 API Key，再从模型选择器选择该 Key 返回的模型。用户无需填写 API 地址、协议、环境变量名或模型清单。

本轮授权覆盖本地源码、合成测试、独立 DSH Profile 安装和浏览器验证。主站 repo、当前 Desktop Profile、生产环境保持原状。提交、推送、npm 发布及市场收录 PR 均单独授权。

## 本轮独立探索所得

1. 官方 npm 的 DSH 0.3.0-rc.5 提供 LlmAdapter、registerAdapter、registerModelDiscovery 和 credentials/reference-updated。适配器可以动态读取目录，不需要把模型写入用户配置。
2. 本机同版本 UI 的 ProviderEditor 仅识别 llm-deepseek、llm-pi-ai。自定义 Provider 不会自动获得原生 Key 表单，因此采用专属设置页及官方 remote.credentials。
3. 本地后端 openai_gateway_chat_completions.go 包含 Chat 与 Responses 上游选择和桥接，包含 Codex OAuth 路径。首版通过 Chat Completions 接入文本和函数工具。该源码结论仍需真实上游验收。
4. dshmarket 安装需要 npm 成品包中的 dsh.bundle.patch 和 Cordis 补丁。用户安装时不运行构建脚本。
5. 探索时 npm 的 DSH latest 为 0.4.0-rc.2，本机为 0.3.0-rc.5。版本兼容范围必须跟随实际测试，不能依据市场能搜到包就宣称兼容。

## 实现方案

| 模块 | 文件 | 行为 |
|---|---|---|
| 包与安装 | package.json、cordis.patch.yml | 原生 ESM，无安装脚本，只新增 HuaLong 插件 |
| 设置页 | src/client.mjs、src/client-state.mjs | 单个密码输入框、连接、移除、状态，凭据留在 DSH 服务 |
| 目录与传输 | src/core.mjs | 固定 API 地址、目录过滤、HTTP 错误脱敏、重定向阻断 |
| 协议 | src/chat.mjs | Chat 请求、多轮工具历史、SSE、usage、取消与截断检测 |
| DSH 适配器 | src/provider.mjs | 读取当前凭据、短期目录缓存、精确模型元数据、请求快照 |
| 生命周期 | src/index.mjs | 注册适配器和目录发现，监听凭据变更，卸载时取消目录请求 |
| 验证 | test/ | 合成输入、真实 DSH 服务注册及完整工具往返 |

Provider ID 固定为 hualong-ai，API Base 固定为 https://api.hualong-ai.com/v1，凭据引用固定为 HUALONG_API_KEY。这些是插件内部值，用户不需要填写。

## 执行顺序与验收条件

### 一、接口和隔离环境

- 重新派出市场、UI 凭据、后端目录与协议三个探索子代理。
- 从官方 npm 安装与本机同版本的测试依赖，实际注册最小适配器。
- 在插件目录下创建独立 DSH_HOME，只操作该 Home 的 hualong Profile。

### 二、凭据及模型目录

- 未配置 Key 时不发华龙请求。
- 新 Key 先进行固定地址的模型发现，成功后由 DSH 凭据服务保存。
- Key 变化或移除后失效缓存并通知 UI，旧请求不得将旧目录写回。
- 主名单只来自当前 Key 的 /models，补充目录只补能力或排除媒体。
- 不从模型名推测价格或能力。媒体目录故障时，仅保留有明确文本能力证据的条目。

### 三、文本和工具协议

- 支持普通文本、system/developer 历史、工具声明、工具参数流和结果回传。
- 每次请求只执行一次，插件不自行重试。
- 校验工具调用的最终 JSON 对象，截断时交给 DSH 丢弃未完成工具。
- 支持流式 usage 尾帧，缓存 Token 与未缓存输入分开计数。
- 处理 UTF-8 跨块、CRLF、SSE 注释、取消、闲置超时、错误事件和不完整 EOF。

### 四、真实宿主集成

- 使用官方 LlmRuntime、CredentialProvider、BlockAssembler 跑注册、目录和工具往返。
- 在隔离 Profile 安装 tarball，实际启动 Web UI，检查 HuaLong 设置页。
- 使用合成 Key 验证本地校验。没有用户提供的测试凭据时，不自动读取旧应用或生产 Key。

### 五、打包和发布准备

- npm pack 检查只包含运行文件与使用说明，不带测试 Home、缓存、依赖或真实凭据。
- 填写准确的测试结果、版本范围、隐私说明和已知限制。
- 仓库地址指向华龙算力现有公开插件仓库的独立子目录，许可沿用该仓库的 MIT 许可。
- 后续获授权再发布 npm，然后按收录仓规范提交 model 分类条目。

## 发布前仍需完成的真实验收

- 用户提供专用测试 Key，并明确可调用范围和费用上限后，验证目录、文本、工具、取消、401/403/429 和真实计费。
- 对当前市场主流 DSH 版本独立安装验证。未验证的版本不扩大兼容声明。
- 一把 Key 绑定多组、模型别名、仅官方客户端限制和无可用上游账号需要分别确认。
- 目录可见性只能说明后端公开了该模型，无法保证每次请求可调度成功。

## 影响和回退

当前开发只影响独立插件目录及其测试 Home。安装不改变用户默认 Provider 或模型。移除 Key 使用设置页的移除功能，卸载插件使用 DSH 插件管理。卸载不默认删除 DSH 凭据，避免清理共享凭据。生产主站无改动，无需生产回滚。

## 后续阶段

余额与实际用量卡片、图片输入、多媒体生成、Responses 专属语义分别作为独立功能推进。首版只声明已实现的文本输入和工具对话能力。

## 公开参考资料

- https://github.com/deepseek-ai/deepseek-harness
- https://github.com/dsh-market/dsh-market
- https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md
- https://registry.npmjs.org/@deepseek-ai/dsh/latest
- https://registry.npmjs.org/dshmarket/latest
