# 受管 MCP 的统一身份接口

Nova 的目标不是让每个 MCP 各写一套南大登录，而是由 Nova 统一完成 CAS 登录、会话保存和
身份释放；具体 MCP 只负责自己的业务授权。本文说明当前已经可用的身份断言接口，以及后续
受管 MCP 注册表应如何接入。

**现状**：`nova_identity_assertion` 和 JWKS 已实现；受管 MCP 注册表、用户授权和逐 MCP
scope 限制尚未实现。不要把它当成完整的授权系统使用。

## 设计边界

1. 下游 MCP 永远接触不到密码、CASTGC、门户 Cookie、Agent 会话或 OAuth 令牌。
2. Nova 用 Ed25519 签发短期 JWT；下游用 JWKS 离线验签，不必回调 Nova。
3. 断言绑定 `aud`、`scope` 和 `agent_id`（Agent 会话 ID，或 OAuth 的
   `oauth:<client_id>`），可短期使用。
4. 断言只证明「某 Nova 用户在某时刻通过了南大 CAS」，不证明用户已获准使用某个下游 MCP。
   后者要等注册表和 grant 落地。
5. 每次签发写入 `nova.events`，可按用户或 Agent 会话审计。

## 当前接口

真正对下游可用的入口是 MCP 工具 `nova_identity_assertion`；实现落在
`SessionService.assertion()`。受管 MCP 是独立服务，不能 import Nova 源码，因此它只应依赖
工具输入、JWT claims 和 JWKS，不要依赖 Nova 内部类型，也不要直接读
`nova.nju_sessions` 或自己发 token。

MCP 工具调用：

```json
{
  "name": "nova_identity_assertion",
  "arguments": {
    "audience": "mcp://calendar",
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
  "audience": "mcp://calendar",
  "scopes": ["calendar:read"],
  "keyId": "nova-ed25519-v1"
}
```

约束（与 `sessionService.assertion` 一致）：

- 调用者必须通过有效的 Nova 身份认证（Agent 会话或 OAuth access token）；
- 该用户必须有一个 `active` 的南大会话；
- `audience` 必填，最长 200 字符；
- `scopes` 可省略，最多 32 个，每项为 1–64 位的 `[a-z][a-z0-9:_-]` 标识；
- `ttlSeconds` 范围 **60–3600 秒**，默认 **300 秒**；
- 返回值不带学号、姓名、CASTGC 或原始令牌；学号在 JWT 的 `nju_sub` 中。

`nova_whoami` 是另一个接口：它会重新向 CAS 确认身份并返回完整属性，但**不签发 JWT**。
受管 MCP 不应要求用户把 `nova_whoami` 的输出转发给自己，而应验证断言。

## JWT 内容

Header：

```json
{
  "alg": "EdDSA",
  "typ": "JWT",
  "kid": "nova-ed25519-v1"
}
```

Payload：

```json
{
  "iss": "https://nova.example.com",
  "sub": "9f7a4f38-2d5e-4a0e-9f45-2a3f4c5d6e7f",
  "aud": "mcp://calendar",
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
| `iss` | 签发者，默认等于 `NOVA_PUBLIC_BASE_URL`，可用 `NOVA_ASSERTION_ISSUER` 覆盖 |
| `sub` | Nova 用户 UUID，不是学号；同一用户在不同 MCP 中保持一致 |
| `aud` | 目标 MCP 的标识；下游必须精确校验 |
| `iat` / `exp` | 签发和过期时间（Unix 秒） |
| `jti` | 单次断言 ID；需要防重放时自行缓存 |
| `scope` | 空格分隔的 scope；没有 scope 时为空字符串 |
| `agent_id` | 发起调用的 Agent 会话 ID；OAuth 为 `oauth:<client_id>`。不是学号，也不保证跨 Host 重启稳定 |
| `nju_sub` | 南大 CAS 主体（学号/工号）；理论上可空，下游应按可选处理 |
| `nju.auth_time` | 当前 CAS 会话的登录时间（Unix 秒），不是最近校验时间 |
| `acr` | 固定为 `nju-cas`，表示身份来源 |

断言**不包含**姓名、院系、身份证号、手机号、密码、CASTGC、门户 Cookie 或原始令牌。

## 下游验签

下游 MCP 从 `/.well-known/nova-jwks.json` 获取公钥，按 `kid` 选择并验签。下面是
Node.js 的最小实现；生产代码还应加上 JWKS 缓存、超时和错误处理。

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
  if (typeof claims.iat !== 'number' || claims.iat > now + 60) {
    throw new Error('issued in the future');
  }
  return claims;
}
```

生产环境还应：

- 固定允许的 `iss`，不要从 JWT 里读取 JWKS URL 再无条件信任；
- 把 `aud` 固定为本 MCP 自己的标识，不能接受调用方随意指定的 audience；
- 只通过 HTTPS 获取 JWKS，并缓存公钥；遇到未知 `kid` 时刷新一次；
- 把断言当作 Bearer credential：只在 TLS 上传输，不写日志、不回显给用户；
- 如需一次性语义，按 `jti` 做短期重放缓存；JWT 本身已有较短有效期；
- 只有当注册表下发 grant 后，才把 `scope` 当作授权依据。

## 尚未实现的授权层

当前任何有效 Nova 身份凭证（Agent 会话或 OAuth access token）都能为**任意** `audience`
和任意合法 `scope` 申请断言。OAuth token 是账号级授权，不细分到某个 Agent
会话。因此：

- `aud` 只用于防止断言被另一个 MCP 误用，**不是**「该用户已购买/获准使用此 MCP」的证明；
- 下游不能仅凭 `scope` 字符串就授予敏感操作；
- 在 grant 机制完成前，受管 MCP 应把断言用于「识别用户」，业务权限仍由自己的白名单/订阅
  关系决定。

计划中的注册表模型（尚未建表）：

```text
nova.managed_mcps
  id, name, audience, jwks_url?, allowed_scopes, status, created_at

nova.user_mcp_grants
  user_id, managed_mcp_id, scopes, expires_at, revoked_at
```

落地后的流程：

1. 管理员登记受管 MCP，配置固定 `audience` 和允许的 scope；
2. 用户为自己的账号授权某个受管 MCP（不是按单个 Agent 授权，这样同一用户的多个 Agent
   和设备共享同一份授权）；
3. 调用 `nova_identity_assertion` 时，Nova 校验用户对该 MCP 的 grant，并只签发被授予的
   scope；
4. 受管 MCP 验签并按 `sub` / `nju_sub` 识别用户，按 grant 后的 `scope` 授权；
5. 所有签发、授权、吊销写 `nova.events`。

## 密钥与轮换

- Ed25519 seed 由 master key 通过 HKDF-SHA-256 派生：salt `nova-mcp`，info
  `assertion-signing-v1`。
- `kid` 固定为 `nova-ed25519-v1`；进程重启后 JWKS 不变。
- 更换 `NOVA_MASTER_KEY` 会同时更换签名密钥：已签发但未过期的断言会验签失败，数据库中的
  CASTGC 也无法解密。当前没有多密钥并存的平滑轮换。
- 未来轮换需要 JWKS 同时发布新旧公钥，下游按 `kid` 验签，旧断言全部过期后再移除旧钥。

## 不使用 CAS service ticket

Nova 不把 CASTGC 换成第三方 service ticket 再转交下游：

- 需要 CAS 侧为每个下游注册 service，部署和信任边界复杂；
- ticket 一次性，先验证再转发或重复签发都不可靠；
- 下游仍要理解 CAS 票据格式，并没有减少集成工作。

因此下游只依赖 Nova 的 Ed25519 断言和 JWKS，不依赖 CAS 的 proxy/service ticket 能力。
