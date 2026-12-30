# 隐私与网络行为

HuaLong 插件使用 DSH 自带凭据服务保存 API Key。实际存储方式及其保护水平由 DSH 的凭据 Provider 决定。插件不声称这些凭据已经过操作系统钥匙串加密。

插件只向 https://api.hualong-ai.com/v1 发送授权请求。目录读取使用 models、models?format=codex、image-models、video-models。推理使用 chat/completions。请求不会跟随重定向，也不携带 Cookie。

模型请求会向华龙发送当前对话、系统提示、工具定义和工具结果。这些内容可能包含用户在 DSH 中打开的项目资料。华龙上游处理和保留数据的规则以华龙服务条款为准。

插件不添加遥测，不将 Key 放进 URL，不将 Key 写入插件配置、日志或浏览器本地存储。设置页只读取配置状态和脱敏预览。成功保存后清空输入框。

移除凭据会调用 DSH 的 unset。若环境变量或其他低优先级来源仍提供同名凭据，DSH 可能继续报告已配置，页面以 DSH 返回的来源为准。卸载插件不会自动销毁共享凭据。
