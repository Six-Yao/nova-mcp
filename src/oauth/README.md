# oauth

OAuth 2.1 授权服务器。公开入口是 `src/oauth/api.ts`。

相关文档：[架构总览](../../docs/architecture.md)、[安全不变量](../../docs/invariants.md)。

## 内容

- `service.ts`：客户端、授权码、token、refresh 轮换、scope、grant 统计。
- `provider.ts`：把 Nova 的用户和会话适配成 SDK 的 OAuth provider。
- `app.ts`：Express 路由（`/authorize`、`/token`、`/register`、`/revoke`、登录页）。
- `pages.ts`：OAuth 登录/同意页，复用 `portal/api.ts` 的 HTML 外壳。
- `paths.ts`：OAuth 路由表的唯一来源，server 通过 `isOAuthPath` 判断是否挂载。
- `api.ts`：只公开服务、provider、子应用和路由判断；页面函数留在模块内。

## 规则

- 不 import `auth`；会话判断通过 `core/contracts.ts` 的 `SessionLookup` 注入。
- 授权码一次性；PKCE 只接受 S256；redirect URI 精确匹配。
- refresh token 严格轮换，旧值在 `for update` 事务中吊销。
- access token 校验必须同时确认用户仍有活跃 NJU 会话。
- 不在日志、页面或错误中输出原始 token。
