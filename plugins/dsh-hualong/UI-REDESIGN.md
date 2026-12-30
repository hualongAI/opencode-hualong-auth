# 客户端界面开发

## 文件组织

布局在 scripts/client-view.inc，样式在 src/client.css，原始 Logo 和 Phosphor 图标在 assets。运行 npm run build:client 更新 src/client.mjs。客户端依赖宿主共享 React，不增加 React 副本。

## 主题

DSH 在 body 上通过 data-ds-dark-theme 投影当前生效的深色模式。存在该属性时显示深色背景 Logo，移除属性时显示浅色背景 Logo。页头和侧栏使用相同规则，不根据操作系统偏好或主题名称推断。

## 交互

只有通过 Key 和目录校验后才保存。连接失败保留当前配置。输入在成功保存后清空并恢复隐藏。已保存凭据不自动视为已验证连接。移除操作要求确认。

## 回归检查

npm test 包含 Key、模型、流、工具以及客户端行为测试。主题回归覆盖真实宿主选择器和两张原始 PNG 的字节一致性。
