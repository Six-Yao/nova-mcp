# server

HTTP 组合层。公开入口是 `src/server/api.ts`。

相关文档：[架构总览](../../docs/architecture.md)、[数据面目标](../../docs/data-plane.md)。

## 内容

- `http.ts`：创建唯一的 `node:http` 监听器，设置安全头，分派：
  - `/healthz`
  - `/.well-known/nova-jwks.json`
  - OAuth 子应用（`oauth/api.createOAuthApp`）
  - `/mcp` → `mcp/api.handleMcp`
  - 其他 → `portal/api.handlePortal`
- 构造 OAuth provider、Cookie codec、门户限流器和同源检查回调。
- 管理监听、错误处理、`closeAllConnections` 和关闭。

## 规则

- 不在这里写业务规则、SQL 或登录逻辑。
- 业务处理放在对应模块，`server` 只负责路由、依赖注入和生命周期。
- 新增 OAuth 路径时同时更新 `isOAuthPath` 和 discovery/测试。
