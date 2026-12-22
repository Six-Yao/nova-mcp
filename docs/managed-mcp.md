---
date: 2026-12-22
status: current
code:
  - src/mcp/proxy.ts
  - src/mcp/tools.ts
  - src/auth/sessionService.ts
  - src/persistence/store.ts
  - db/migrations/001_initial.sql
---

# Managed MCP

## 是什么

受管 MCP 是 Nova 对外部 MCP 的代理与身份契约。每个受管 MCP 有独立路径
`/mcp/<slug>`，用户按 Agent 或 OAuth 客户端安装；网关校验通过后，把短期 Ed25519
身份断言转发给上游。

上游不需要实现南京大学登录，也永远接触不到密码、CASTGC、门户 Cookie、Agent 会话或
OAuth 令牌。它拿到的是“这个用户、这个 principal、这个 MCP、这些 scope”的短期证明。

受管 MCP 解决身份与能力授权；用户数据由数据面按需提供，见
[`data-plane.md`](./data-plane.md)，文件交付由独立控制面提供，见
[`file-delivery.md`](./file-delivery.md)。文件正文不经过受管 MCP 代理或 Nova。
主 MCP 的目录、安装、工具发现和通用调用契约见
[`mcp-catalog.md`](./mcp-catalog.md)。

本文定义当前实现的身份契约；上一版实现见 `archive` 分支，仅作参考。

## 契约

### 端点

门户信息架构、安装入口和视觉规则见 [`portal-ui.md`](./portal-ui.md)；
下表描述当前实现。

| 路径 | 用途 |
| --- | --- |
| `/` | 公开目录：已发布 MCP 和应用详情入口，不提交安装 |
| `/docs`、`/docs/*` | 下游接入文档 |
| `/apps/<slug>` | 登录后的应用详情和当前连接，只读 |
| `/dashboard` | 控制台：账户、已安装 MCP、可安装 MCP、OAuth 授权 |
| `/dashboard/install`、`/dashboard/uninstall` | 安装和卸载受管 MCP |
| `/oauth/authorize`、`/oauth/clients/revoke` | OAuth 授权确认和单客户端撤销 |
| `/mcp` | Nova 自身的 MCP（身份工具及受管 MCP 目录、安装和路由工具） |
| `/mcp/<slug>` | 受管 MCP 代理入口 |
| `/.well-known/nova-jwks.json` | Ed25519 公钥 |
| `/.well-known/oauth-protected-resource` | OAuth 受保护资源元数据 |

### 认证失败

对 `POST /mcp` 和 `/mcp/<slug>`，缺失凭据或凭据失效必须返回 HTTP 401，并设置
`WWW-Authenticate`，其中 `resource_metadata` 指向
`/.well-known/oauth-protected-resource`。Bearer token 无效时同时带
`error="invalid_token"`。

401 是 MCP 客户端触发 OAuth 重新授权的协议信号；不能用 HTTP 200 的 JSON-RPC
认证错误代替。`/mcp` 的 `initialize?session=1` 仍允许创建未绑定的 Agent 会话，是
无凭据初始化的例外。

访问 `/mcp/<slug>` 需要同时满足：

1. 有效的 OAuth access token，或已绑定南京大学用户的 Agent transport session；
2. 用户有一个 `active` 的南京大学会话；
3. token 对应的 principal（OAuth 客户端或 Agent）在该 MCP 上有未撤销的安装；
4. 用户身份属性满足该 MCP 的 `required_attributes`（若配置）。

安装记录在每个代理请求上重新检查。卸载是软撤销：写入 `revoked_at`，同时删除该用户
在该 MCP 上属于这个 principal 的代理会话；下一次请求立即返回 403，上游不会收到断言。

### 注册

管理员用 CLI 注册或更新，不需要改网关代码：

```bash
npm run mcp:register -- \
  --slug calendar \
  --name 校历 \
  --audience calendar \
  --url https://calendar.example.edu/mcp \
  --scopes calendar:read,calendar:write \
  --attributes '{"affiliation":["student","faculty"]}' \
  --description '课程与校历查询'
```

约束：

- `slug` 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，全局唯一；路径就是 `/mcp/<slug>`。
- `audience` 全局唯一，最长 200 字符；断言里的 `aud` 就是它。
- `upstream_url` 只存在服务端，不能是浏览器可读字段；必须是 `http(s)://`。
- `allowed_scopes` 最多 32 个，是该 MCP 可申请 scope 的上限。
- `--status published|disabled` 默认 `published`；`disabled` 不出现在目录，代理返回
  404。
- `--attributes` 是 JSON 对象，值可以是字符串或字符串数组；每个键都必须与
  `nova.users.identity` 中至少一个值匹配；省略表示只要求已登录。

注册写入 `nova.managed_mcps`；重复执行同一个 `slug` 是幂等更新，不会删除已有安装。

### Principal 与隔离

授权不是账号级的，而是按稳定 principal 隔离：

```text
nova.users 1:n nova.agents 1:n nova.agent_sessions
nova.users 1:n nova.managed_mcp_installations
```

| principal_kind | principal_id | 来源 |
| --- | --- | --- |
| `agent` | `nova.agents.id` | Agent 完成 `nju_login` 后，按 `(user, lower(client_name))` 创建/复用 |
| `oauth_client` | `oauth_clients.client_id` | OAuth 授权成功后的客户端 |

同一个用户的不同 Agent、不同 OAuth 客户端默认互不共享安装。OAuth token 绑定
`client_id`，不能冒充另一个客户端；Agent session token 绑定单个 transport session，
不能用于另一个 Agent。

退出登录是用户级清理：除 NJU 会话、OAuth token 和 Agent binding 外，还会软撤销该
用户全部受管 MCP 安装及其代理会话。重新授权后需要重新安装 MCP。

断言的 `agent_id` 也是稳定 principal：Agent 为 `nova.agents.id`，OAuth 为
`oauth:<client_id>`。不要把它当作学号或短期会话 ID。

### 代理行为

对 `POST/GET/DELETE /mcp/<slug>`：

- 客户端原始 `Authorization`、Cookie、`Mcp-Session-Id` 不转发给上游；
- 上游收到 `Authorization: Bearer <short-lived JWT>` 和 `X-Nova-MCP-Slug: <slug>`；
- 上游收到 `X-Nova-Data-Token`；安装 scope 包含 `nova-file:deliver` 时，另收到
  `X-Nova-File-Token`，否则不发送该头；
- 网关只透传 `accept`、`content-type`、`mcp-protocol-version`、`last-event-id` 等
  协议头；
- 上游返回的 `Mcp-Session-Id` 用 AES-256-GCM 封装后存入
  `nova.managed_mcp_sessions`；
- 客户端只看到网关自己的会话 ID（OAuth 模式为 `nova_mps_...`，Agent 模式复用 Agent
  transport token）；
- 上游 401/403/5xx 原样返回状态和响应体；网关自己的鉴权错误使用 JSON `error` 形状；
- SSE 响应按流式管道转发，客户端断开时中止上游请求；
- 上游重定向被拒绝，避免断言被带到未注册地址。

上游 MCP 可以是无状态服务（不返回 `Mcp-Session-Id`）；此时网关不创建代理会话，客户端
也不应回传 `Mcp-Session-Id`。

### 身份断言

`SessionService.assertion()` 和 MCP 工具 `nova_identity_assertion` 执行：

1. 按 `audience` 查找已注册的受管 MCP；
2. 解析当前请求的 principal，确认未撤销的安装；
3. 校验请求的 scope 是已授权 scope 的子集；
4. 用 Ed25519 签发 JWT，`ttlSeconds` 限制为 60–3600，默认 300。

未注册的 audience 返回 `INVALID_INPUT`；未安装或属性不满足返回 `ACCESS_DENIED`；
没有 active 南大会话返回 `NO_ACTIVE_SESSION`。

工具参数：

```json
{
  "name": "nova_identity_assertion",
  "arguments": {
    "audience": "calendar",
    "scopes": ["calendar:read"],
    "ttlSeconds": 300
  }
}
```

返回：

```json
{
  "assertion": "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6Im5vdmEtZWQyNTUxOS12MSJ9...",
  "expiresAt": "2026-01-01T00:05:00.000Z",
  "audience": "calendar",
  "scopes": ["calendar:read"],
  "keyId": "nova-ed25519-v1"
}
```

JWT claims：

```json
{
  "iss": "https://nova.example.com",
  "sub": "9f7a4f38-2d5e-4a0e-9f45-2a3f4c5d6e7f",
  "aud": "calendar",
  "iat": 1767225600,
  "exp": 1767225900,
  "jti": "2c9e1a7b-...",
  "scope": "calendar:read",
  "agent_id": "6a1b2c3d-...",
  "nju_sub": "20250001",
  "nju.auth_time": 1767222000,
  "acr": "nju-cas"
}
```

| 字段 | 含义 |
| --- | --- |
| `iss` | 签发者，默认 `NOVA_PUBLIC_BASE_URL` 的 origin，可用 `NOVA_ASSERTION_ISSUER` 覆盖 |
| `sub` | Nova 用户 UUID，不是学号 |
| `aud` | 注册时的 `audience`；下游必须精确校验 |
| `scope` | 空格分隔，保证是安装授权 scope 的子集 |
| `agent_id` | 持久 Agent ID，或 `oauth:<client_id>` |
| `nju_sub` | 南大 CAS 主体（学号/工号） |
| `nju.auth_time` | 当前 CAS 会话登录时间，不是最近校验时间 |
| `acr` | 固定 `nju-cas` |

断言不包含姓名、院系、身份证号、手机号、密码、CASTGC、门户 Cookie 或原始令牌。

### 下游验签

下游从 `/.well-known/nova-jwks.json` 获取公钥，按 `kid` 选择并验签。生产代码必须：

- 只接受 `alg=EdDSA`；
- 固定允许的 `iss`，不从 JWT 读取 JWKS URL；
- 把 `aud` 固定为本 MCP 的 audience；
- 校验 `exp`、`iat`，必要时按 `jti` 做短期重放缓存；
- 只在确认 `scope` 后才授予操作权限；
- 只通过 HTTPS 获取并缓存 JWKS，未知 `kid` 时刷新一次；
- 把断言当作 Bearer credential，不写日志、不回显。

下游验签的最小示例见 [`examples/verify-assertion.mjs`](../examples/verify-assertion.mjs)；
本文件只定义必须检查的契约。

## 数据与文件访问

身份断言只回答“是谁、哪个 principal、被授权了什么 scope”，不携带课表、成绩或文件
内容。上游需要南大数据时，使用 `X-Nova-Data-Token` 调用数据面：

```text
上游 MCP ── GET /nju/v1/resources/:namespace/:resource ──► Nova 数据面
```

数据面的 resource、scope、token、错误码和 retention 见
[`data-plane.md`](./data-plane.md)。受管 MCP 的 `allowed_scopes` 同时限制它可以申请的
身份 scope、数据 scope 和文件交付能力；数据面会再次检查安装和 active 会话。

上游需要交付文件时，把 `X-Nova-File-Token` 放入 `Authorization: Bearer`，调用文件
控制面取得目录级上传链接或单文件下载链接，文件正文直接写入 Box 或由本地 Agent
下载。file token 的 claims、TTL、交付目录和错误语义见
[`file-delivery.md`](./file-delivery.md)。

## 安全与错误

- 上游 URL 由管理员配置，属于受信配置；不要把它暴露给浏览器或允许普通用户修改。
- 网关不校验上游 TLS 证书之外的业务身份；下游必须自己验签 JWT。
- OAuth 资源元数据指向 `/mcp`，不是每个 slug 单独一份；客户端连接
  `/mcp/<slug>` 时仍使用同一 OAuth 资源，安装关系在代理层按 slug 校验。
- Agent session 模式下，客户端需要先通过 `/mcp?session=1` 完成 `nju_login`，再把
  同一个 `Mcp-Session-Id` 用于 `/mcp/<slug>`；新客户端应优先使用 OAuth。
- 未绑定的 Agent transport session 只有 10 分钟登录窗口；绑定成功后按
  `NOVA_AGENT_SESSION_TTL_SECONDS` 延长。
- 同一用户用相同 `client_name` 重新连接会复用同一个持久 Agent，因此共享安装。需要
  严格隔离时，应让客户端使用不同的稳定名称。
- 已签发的短期断言只能等过期，不能被网关召回；因此 TTL 要短，卸载后下游应在下一次
  请求失败时停止使用。
- 身份断言、data token 和 file token 都是 Bearer credential，不写日志、不回显，也
  不能互相替代；各自只被对应控制面接受。

## 曾经否决的方案

- 把 CASTGC、门户 Cookie 或 Nova access token 转给上游，让上游直接访问南大系统。
- 把课表、成绩等数据放进身份断言，减少一次数据面回调。
- 允许下游用任意 `audience` 和任意 scope 申请断言。
- 把每个第三方 MCP 的具体工具逐个静态展开进主 MCP；v1 用目录、安装和通用路由
  工具按需发现与调用，见 [`mcp-catalog.md`](./mcp-catalog.md)。
- 按 `client_name` 或 User-Agent 推断用户身份。
- 用长期静态 bearer 替代 OAuth / Agent 会话。
