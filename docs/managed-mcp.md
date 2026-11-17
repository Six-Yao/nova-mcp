# 受管 MCP 代理与身份断言

Nova 在 `mcp.njunova.com` 充当外部 MCP 代理：每个受管 MCP 有独立路径
`/mcp/<slug>`，用户按 Agent 或 OAuth 客户端单独安装，网关校验通过后才把短期身份断言
转发给上游。下游 MCP 不需要实现南京大学登录，也永远接触不到密码、CASTGC、门户 Cookie、
Agent 会话或 OAuth 令牌。

**现状**：注册表、安装关系、`/mcp/<slug>` 代理、门户目录、开发者文档和逐 MCP scope
限制均已实现。`nova_identity_assertion` 只能为已注册且已安装的 audience 签发断言。

## 端点与授权路径

| 路径 | 用途 |
| --- | --- |
| `/` | 公开目录：已发布 MCP、安装入口、开发者文档入口 |
| `/docs` | 下游接入文档 |
| `/apps/<slug>` | 登录后按 Agent / OAuth 客户端安装或卸载 |
| `/dashboard` | 登录态、已安装 MCP、退出 |
| `/mcp` | Nova 自身的 MCP（工具：`nju_login`、`nju_status` 等） |
| `/mcp/<slug>` | 受管 MCP 代理入口 |
| `/.well-known/nova-jwks.json` | Ed25519 公钥 |
| `/.well-known/oauth-protected-resource` | OAuth 受保护资源元数据 |

访问 `/mcp/<slug>` 需要：

1. 有效的 OAuth access token，或已绑定南京大学用户的 Agent transport session
   （`Mcp-Session-Id`）；
2. 该用户有一个 `active` 的南京大学会话；
3. 该 token 对应的 principal（OAuth 客户端）或 Agent 在该 MCP 上有未撤销的安装记录；
4. 用户身份属性满足该 MCP 的 `required_attributes`（若配置）。

安装记录在每个代理请求上重新检查。卸载是软撤销：写入 `revoked_at`，同时删除该用户在该
MCP 上属于这个 principal 的代理会话；下一次请求立即返回 403，上游不会收到断言。

## 注册受管 MCP

管理员使用 CLI 注册或更新，不需要改网关代码：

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

可选参数：

- `--status published|disabled`，默认 `published`；`disabled` 不出现在目录，代理返回 404。
- `--description` 最长 2000 字符。
- `--attributes` 是 JSON 对象，值可以是字符串或字符串数组。每个键都必须与
  `nova.users.identity` 中至少一个值匹配；省略表示只要求已登录。

约束：

- `slug` 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，全局唯一；路径就是 `/mcp/<slug>`。
- `audience` 全局唯一，最长 200 字符；断言里的 `aud` 就是它。
- `upstream_url` 只存在服务端，不能是浏览器可读字段；必须是 `http(s)://`。
- `allowed_scopes` 最多 32 个，作为该 MCP 可申请 scope 的上限。

注册写入 `nova.managed_mcps`；重复执行同一个 `slug` 是幂等更新，不会删除已有安装。

## Principal 与隔离

授权不是账号级的，而是按稳定 principal 隔离：

```text
nova.users 1:n nova.agents 1:n nova.agent_sessions
nova.users 1:n nova.managed_mcp_installations
```

| principal_kind | principal_id | 来源 |
| --- | --- | --- |
| `agent` | `nova.agents.id` | Agent 完成 `nju_login` 后，按 `(user, lower(client_name))` 创建/复用持久 Agent |
| `oauth_client` | `oauth_clients.client_id` | OAuth 授权成功后的客户端 |

同一个用户的不同 Agent、不同 OAuth 客户端默认互不共享安装。OAuth token 绑定
`client_id`，不能冒充另一个客户端；Agent session token 绑定单个 transport session，
不能用于另一个 Agent。

断言的 `agent_id` 也是稳定 principal：Agent 为 `nova.agents.id`，OAuth 为
`oauth:<client_id>`。不要把它当作学号或短期会话 ID。

## 安装与卸载

用户从 `/` 或 `/apps/<slug>` 选择 principal 安装。门户只允许安装自己拥有的 Agent 或
OAuth 客户端；服务端会再次校验所有权，不能通过改表单安装到别人的客户端。

安装时：

1. 要求用户有 active 的南京大学会话；
2. 校验 principal 属于当前用户；
3. 校验 `required_attributes`；
4. 写入 `nova.managed_mcp_installations`，scope 取该 MCP 的 `allowed_scopes`。

卸载只能撤销自己的安装。卸载成功后，该用户在该 MCP 上属于这个
`(principal_kind, principal_id)` 的 `managed_mcp_sessions` 立即删除，代理请求不会转发到
上游。OAuth `client_id` 是全局的，删除条件必须同时带 `user_id`，不能影响其他用户对同一
客户端的安装或会话。

## 代理行为

对 `POST/GET/DELETE /mcp/<slug>`：

- 客户端原始 `Authorization`、Cookie、`Mcp-Session-Id` 不会转发给上游；
- 上游收到 `Authorization: Bearer <short-lived JWT>` 和 `X-Nova-MCP-Slug: <slug>`；
- 网关只透传 `accept`、`content-type`、`mcp-protocol-version`、`last-event-id` 等协议头；
- 上游返回的 `Mcp-Session-Id` 用 AES-256-GCM 封装后存入 `nova.managed_mcp_sessions`；
- 客户端只看到网关自己的会话 ID（OAuth 模式为 `nova_mps_...`，Agent 模式复用 Agent
  transport token）；
- 上游 401/403/5xx 原样返回状态和响应体；网关自己的鉴权错误使用 JSON `error` 形状；
- SSE 响应按流式管道转发，客户端断开时中止上游请求；
- 上游重定向被拒绝，避免断言被带到未注册地址。

上游 MCP 可以是无状态服务（不返回 `Mcp-Session-Id`）；此时网关不创建代理会话，客户端也不
应回传 `Mcp-Session-Id`。

## 身份断言

`SessionService.assertion()` 和 MCP 工具 `nova_identity_assertion` 现在执行：

1. 按 `audience` 查找已注册的受管 MCP；
2. 解析当前请求的 principal，确认未撤销的安装；
3. 校验请求的 scope 是已授权 scope 的子集；
4. 用 Ed25519 签发 JWT，`ttlSeconds` 限制为 60–3600，默认 300。

未注册的 audience 返回 `INVALID_INPUT`；未安装或属性不满足返回 `ACCESS_DENIED`；没有
active 南大会话返回 `NO_ACTIVE_SESSION`。不能再用任意 `audience` 和任意 scope 申请断言。

MCP 工具参数：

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

### JWT claims

Header：

```json
{ "alg": "EdDSA", "typ": "JWT", "kid": "nova-ed25519-v1" }
```

Payload：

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
| `nju_sub` | 南大 CAS 主体（学号/工号），可能为空 |
| `nju.auth_time` | 当前 CAS 会话登录时间，不是最近校验时间 |
| `acr` | 固定 `nju-cas` |

断言不包含姓名、院系、身份证号、手机号、密码、CASTGC、门户 Cookie 或原始令牌。

## 下游验签

下游从 `/.well-known/nova-jwks.json` 获取公钥，按 `kid` 选择并验签。生产代码必须校验
`alg`、`iss`、`aud`、`exp`，并且只在确认 `scope` 后才授予操作权限。

```ts
import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';

type Claims = {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
  scope: string;
  agent_id: string;
  nju_sub: string | null;
  'nju.auth_time': number;
  acr: string;
};

export function verifyNovaAssertion(
  jwt: string,
  jwks: { keys: JsonWebKey[] },
  options: { issuer: string; audience: string; now?: number },
): Claims {
  const parts = jwt.split('.');
  if (parts.length !== 3) throw new Error('malformed JWT');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'EdDSA') throw new Error('unexpected alg');

  const jwk = jwks.keys.find((key) => key.kid === header.kid);
  if (!jwk) throw new Error('unknown signing key');
  const ok = verify(
    null,
    Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'),
    createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(signaturePart, 'base64url'),
  );
  if (!ok) throw new Error('bad signature');

  const claims = JSON.parse(
    Buffer.from(payloadPart, 'base64url').toString('utf8'),
  ) as Claims;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (claims.iss !== options.issuer) throw new Error('wrong issuer');
  if (claims.aud !== options.audience) throw new Error('wrong audience');
  if (claims.acr !== 'nju-cas') throw new Error('unexpected acr');
  if (typeof claims.exp !== 'number' || claims.exp <= now) throw new Error('expired');
  if (typeof claims.iat !== 'number' || claims.iat > now + 60) throw new Error('future iat');
  return claims;
}
```

建议：

- 固定允许的 `iss`，不要从 JWT 读取 JWKS URL；
- 把 `aud` 固定为本 MCP 的 audience；
- 只通过 HTTPS 获取并缓存 JWKS，未知 `kid` 时刷新一次；
- 把断言当作 Bearer credential，不写日志、不回显；
- 需要一次性语义时按 `jti` 做短期重放缓存；
- `scope` 只决定 MCP 内部的业务权限，不替代 MCP 自己的订阅/白名单。

## 数据模型

`db/migrations/002_managed_mcp.sql` 新增：

```text
nova.managed_mcps
  id, slug, name, description, audience, upstream_url,
  allowed_scopes, required_attributes jsonb, status, timestamps

nova.managed_mcp_installations
  id, managed_mcp_id, user_id, principal_kind, principal_id,
  scopes, installed_at, revoked_at
  唯一活跃索引: (user_id, managed_mcp_id, principal_kind, principal_id) where revoked_at is null

nova.managed_mcp_sessions
  id, token_hash, managed_mcp_id, user_id, agent_session_id,
  oauth_client_id, principal_kind, principal_id,
  upstream_session_sealed, timestamps, expires_at
```

`upstream_session_sealed` 用 master key 派生的 AES-256-GCM 加密，AAD 为
`nova:managed-mcp-session:<id>`；数据库转储不会直接得到上游会话 ID。`token_hash` 是带
keyed hash，不保存原始会话 token。

## 运维

- 空库：运行 `npm run migrate:prod`（依次应用 `001_init.sql`、`002_managed_mcp.sql`），
  再以 bootstrap 超级用户执行 `db/grants.sql`。`002` 已纳入
  `test/unit/migrations.test.ts` 的 SHA-256 校验。
- 已有库：本仓库不提供原地升级。旧库与当前基线/迁移校验和不一致时必须备份后重建；
  不要只补跑 `002`。每次完整部署后都要重跑 `db/grants.sql`，其中包括给
  `nova.managed_mcp_sessions` 的 DELETE 权限。
- 清理：进程每小时删除过期代理会话；卸载会立即删除对应 principal 的会话。
- 审计：注册、安装、卸载、断言签发写入 `nova.events`，不记录原始 token 或断言。
- 禁用 MCP：用 CLI 设置 `--status disabled`。已有安装保留，但目录和代理都不再暴露。
- 删除 MCP：当前不提供 CLI 删除；直接删除 `managed_mcps` 行会级联删除安装和代理会话。
  生产环境应先 `disabled`，确认无流量后再清理。

## 安全边界与已知限制

- 上游 URL 由管理员配置，属于受信配置；不要把它暴露给浏览器或允许普通用户修改。
- 网关不校验上游 TLS 证书之外的业务身份；下游必须自己验签 JWT。
- OAuth 资源元数据仍指向 `/mcp`，不是每个 slug 单独一份；客户端连接
  `/mcp/<slug>` 时仍使用同一 OAuth 资源，安装关系在代理层按 slug 校验。
- Agent session 模式下，客户端需要先通过 `/mcp?session=1` 完成 `nju_login`，再把同一个
  `Mcp-Session-Id` 用于 `/mcp/<slug>`；新客户端应优先使用 OAuth。
- 同一用户用相同 `client_name` 重新连接会复用同一个持久 Agent，因此共享安装。需要严格
  隔离时，应让客户端使用不同的稳定名称。
