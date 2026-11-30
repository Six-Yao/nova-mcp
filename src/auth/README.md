# auth

南京大学登录与会话领域。公开入口是 `src/auth/api.ts`。

相关文档：[架构总览](../../docs/architecture.md)、[受管 MCP](../../docs/managed-mcp.md)、
[安全不变量](../../docs/invariants.md)。

## 内容

- `create.ts`：模块工厂，内部装配 CAS 客户端、secret box、断言签名器。
- `sessionService.ts`：登录、校验、whoami、退出、身份断言、Agent 登录、受管 MCP 安装与授权。
- `sessionState.ts`：为 OAuth 提供 `SessionLookup` 的只读适配器。
- `scheduler.ts`：基于数据库 lease 的 CAS 保活。
- `types.ts`：视图类型和 `toUserView` / `toSessionView` 等转换。
- `cas/`：CAS HTTP 客户端、HTML 解析、CookieJar、密码加密、滑块验证。CAS 是内部实现，
  其他模块不直接 import。

## 公开 API

`SessionService`、`createSessionService`、`KeepaliveScheduler`、`createSessionLookup`、
`StatusReport`，以及受管 MCP 的公开视图类型。`hasActiveSession` 函数、`toUserView` / `toSessionView` 和逐字段视图类型留在
模块内部，测试直接引用 `types.ts`。

## 规则

- 不 import `oauth`；需要统计/吊销 grant 时用 `core/contracts.ts` 的 `OAuthGrantAdmin`。
- `NOVA_MASTER_KEY` 只通过 `AesGcmSecretBox` / `AssertionSigner` 使用。
- 同一用户只允许一个活跃 NJU 会话；Agent 登录 state 一次性。
- 受管 MCP 安装按持久 Agent / OAuth 客户端隔离；每次代理请求重新检查。
- 断言只能为已注册且已安装的 audience 签发，scope 必须是安装授权的子集。
- CAS 请求保持 `redirect: 'manual'`；成功判定同时检查 CASTGC 和 302/200。
