# HuaLong DSH 插件验证记录

候选版本为 dsh-hualong@0.1.0。合成测试使用 fixture。另用本机已配置的 HuaLong Key 做了只读目录检查和 5 次短推理探针。Key 仅在进程内读取和使用，没有写入 DSH Profile、文档或打包文件。

## 自动化结果

| 检查 | 结果 |
|---|---|
| DSH 0.3.0-rc.5 官方 npm 运行时完整合成测试 | 60 项通过，0 项失败 |
| DSH 0.4.0-rc.2 官方 npm 运行时完整合成测试 | 60 项通过，0 项失败 |
| Node ESM 语法及构建检查 | 通过 |
| 设置页磁盘源码执行、ASCII Key 校验、失败不保存、保存后清空 | 通过，22 项客户端用例包含在总数中 |
| DSH Provider、凭据更新、模型更新通知、候选 Key 发现 | 通过 |
| 两轮工具调用及结果回传 | 通过 |
| SSE 跨块 UTF-8、CRLF、工具片段、usage、取消、超时、断流 | 通过 |
| HTTP 鉴权、路径白名单、错误脱敏、重定向阻断 | 通过 |
| npm 打包文件白名单 | 通过。包中不含测试、依赖目录、隔离 Profile 或本地 mock |
| GitHub monorepo 子目录安装 | 在全新隔离 Profile 中安装成功，bundle 加入 DSH 插件组合 |
| GitHub 安装后的 DSH Web 启动 | 返回 HTTP 200，隔离服务已停止 |
| 真实 Key 目录发现 | 成功，返回 12 个可用文本模型 |
| 真实 DSH 流式请求 | 通过完整 LlmRuntime 管线正常结束，回复 2 个字符，usage 为 37 个输入 Token、15 个输出 Token，低于 32 Token 上限 |
| 真实 DSH 输出上限 | 完整 DSH LlmRuntime 流程在 8 Token 上限下报告 8 个输出 Token，并以 max-tokens 正常结束 |
| 真实推理输出总量 | 5 次短探针合计报告 59 个输出 Token。未计算美元费用，价格口径未核实 |

两套 DSH 版本的测试都使用该版本官方 npm 包和相同的合成 fixture。桌面应用实际运行版本是 0.3.0-rc.5。0.4.0-rc.2 已通过模块与服务接口的合成测试，尚未在对应桌面应用中做图形界面安装验收。

## 隔离 Profile 安装

- 新建了位于 .harness/dsh-home 的隔离 Web Profile。
- 使用本地产生的 .tgz 通过 DSH 插件 CLI 安装，没有改动 Desktop Profile。
- 另一个全新 Profile 通过 GitHub monorepo 子目录安装了 main 上的版本。
- dsh --dump-config 显示 dsh-hualong 已被加入插件组合。
- 启动 DSH Web 后，登录初始化返回 HTTP 200。服务只绑定 127.0.0.1，验证后已停止。
- 页面 HTML 中出现 dsh-hualong 包标识。未在真实浏览器内点击 HuaLong 设置页或模型选择器，也未验证安装 Profile 中的客户端插槽最终渲染。

Electron 阻止了 NODE_OPTIONS 注入，所以隔离 Web 启动没有连接模拟上游。真实目录、流式回复和工具往返均由 DSH 服务测试中的合成 fetch 验证。没有把任何浏览器测试 Key 写入 Profile。

## 尚未覆盖

1. 实际 Web 或桌面浏览器中的设置插槽视觉验收。
2. 华龙真实目录响应、账号多组汇总和真实错误码。
3. 真实 OpenAI/Codex、Anthropic、Gemini 分组的流式与工具桥接行为。
4. 上游额度、工具 schema 边界、客户端准入限制、模型别名与媒体别名的真实数据形态。
5. 真实请求取消对远端服务端计算的影响。
6. npm 公共发布是可选项，当前 npm 没有登录。dshmarket 条目 PR 已提交，等待目标仓库满 24 小时后自动重跑年龄门槛，以及维护者审核。

最初一次完整 DSH LlmRuntime 测试发现 maxTokens 未进入 Chat 请求，因此先修复为在没有模型参数清单时使用标准 max_tokens 字段。修复后，一条低推理档位、32 Token 上限的请求正常完成，回复 2 个字符并用了 15 个输出 Token。另一条 8 Token 上限请求准确达到 8 个输出 Token，以 max-tokens 结束。5 次探针使用合成提示，没有用户对话内容。真实 HTTP 200 或目录可见仍不保证后端一直有可调度账号。

## 本地候选包

artifacts/dsh-hualong-0.1.0.tgz 是本轮生成的本地候选包。仓库地址和 MIT 许可沿用华龙现有公开插件仓库。市场 PR #28142 已提交，README 检查通过，年龄门槛尚未满足。npm 未登录，且市场允许 GitHub 源码安装，所以没有阻塞目录提交。

本地回退方式是在隔离 Profile 中移除该包或禁用对应插件。主站代码、数据库和生产环境没有变更。
