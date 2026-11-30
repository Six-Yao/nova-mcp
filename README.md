# Nova MCP

Nova 是南京大学统一身份认证的 MCP 网关。Agent 不需要接触密码、CASTGC 或长期令牌：
在 Host 里只配置一个 URL，用户在浏览器完成南京大学登录和一次授权，当前 Host 就获得了
自己的访问凭证。

Nova 同时支持两种 URL-only 登录方式，Host 按自己的能力选择：

- **OAuth（推荐）**：默认端点 `/mcp`。Host 发现 `401` 后自动走 OAuth 2.1 + PKCE。
  适用于 Qoder、Claude Code、Codex 等会注入 OAuth 的 Host。配置里没有 `headers`，
  也不需要先打开门户。
- **Agent 会话**：浏览器会话端点 `/mcp?session=1`。Host 保留 `Mcp-Session-Id` 时，调用一次
  `nju_login`，浏览器登录后自动绑定到当前 MCP 会话。适用于 DSH 等不支持 OAuth 的 Host。

```text
  Agent / MCP Host                    Nova                         PostgreSQL
  ─────────────────                   ────                         ──────────
  initialize (/mcp) ────────────────▶ 401 + resource_metadata
  OAuth 发现 / authorize ───────────▶ 浏览器 CAS 登录 + 用户确认授权
        ◀──────── access token ────── 数据库只保存 keyed hash
  tools/call + Bearer ──────────────▶ 验证 token → 用户 ────────▶ 解密 CASTGC

  initialize (/mcp?session=1) ──────▶ 创建 agent_session
        ◀──────── Mcp-Session-Id ────  （只保存 keyed hash）
  nju_login → 浏览器登录 ───────────▶ 绑定当前 agent_session
```

这种方式解决了过去最麻烦的几件事：

- **不用先登录再复制令牌。** 配置里没有 `Authorization`，OAuth 或浏览器登录完成后配置
  不变，直接继续。
- **默认安全，浏览器会话模式显式开启。** `/mcp` 默认要求 OAuth；只有明确使用
  `/mcp?session=1` 的 Host 才会进入浏览器会话登录，不靠猜测 User-Agent 或客户端名称。
- **不用手工管理令牌生命周期。** OAuth refresh token 自动轮换；退出账号会同时吊销所有
  OAuth 令牌和 Agent 绑定。
- **每位用户、每个 Host 独立授权。** 同一个用户可以同时使用多个 Agent，互不共享凭证。
- **受管 MCP 也走同一个身份面。** 外部 MCP 注册后各有独立路径 `/mcp/<slug>`，用户按
  Agent 或 OAuth 客户端安装；Nova 在每次代理请求上校验安装并注入短期 Ed25519 断言，
  上游拿不到南大密码、CASTGC 或 Nova token。目录和接入文档在门户 `/` 与 `/docs`。

---

## 代码结构

维护者先读 [`AGENTS.md`](AGENTS.md)，再按 [`docs/README.md`](docs/README.md) 的路线
进入目标模块的 `src/<module>/README.md` 和 `api.ts`。文档入口：

- 模块边界、依赖矩阵和请求生命周期：[`docs/architecture.md`](docs/architecture.md)
- 受管 MCP 身份与代理契约：[`docs/managed-mcp.md`](docs/managed-mcp.md)
- 南大数据面目标契约：[`docs/data-plane.md`](docs/data-plane.md)
- 密钥、会话、OAuth、数据库不变量：[`docs/invariants.md`](docs/invariants.md)
- 数据库角色与 people 隔离：[`docs/database-permissions.md`](docs/database-permissions.md)

`docs/data-plane.md` 描述的是数据面目标，当前 `src/data/` 尚未创建；不要把它当作
现有 API 文档使用。

```bash
npm run arch:check   # 跨模块 import / pg / 环检查
npm run typecheck
npm test
```

---

## 快速开始

要求：Docker **29+**（含 Compose v2）或 Node.js **20.19+**（推荐 22/24）、
PostgreSQL **14+**、可访问 `https://authserver.nju.edu.cn`。

### 方式 A：Docker Compose（推荐）

```bash
# 1. 生成本地配置（不要提交 .env.docker）
cp .env.docker.example .env.docker
chmod 600 .env.docker
# 用 openssl rand -hex 24 生成四个数据库密码；
# 用 npm run keygen 或 openssl rand -base64 32 生成 NOVA_MASTER_KEY。

# 2. 本机 HTTP 调试时还要改：
#    NOVA_PUBLIC_BASE_URL=http://localhost:3927
#    NOVA_COOKIE_SECURE=false
#    NOVA_TRUST_PROXY=false
#    NOVA_PUBLIC_ALLOW_INSECURE=true

# 3. 启动数据库、迁移、授权、应用
docker compose --env-file .env.docker up -d --build
```

打开 <http://localhost:3927>。`db` 没有发布端口；只有应用端口绑定在
`NOVA_BIND_ADDRESS`（默认 `127.0.0.1`）。生产环境把 `NOVA_PUBLIC_BASE_URL` 改成 HTTPS
并放在反向代理后面，见[生产部署](#生产部署)。

### 方式 B：本机 Node 开发

```bash
npm ci
# 1. 用 PostgreSQL 超级用户连接维护库 postgres，创建角色、库和 schema
psql "postgres://postgres@127.0.0.1:5432/postgres" -v ON_ERROR_STOP=1 \
  -v db_name=nova_mcp \
  -v migrator_password='...' \
  -v gateway_password='...' \
  -v readonly_password='...' \
  -f db/bootstrap.sql

# 2. 以迁移角色建表
DATABASE_URL=postgres://nova_migrator:...@127.0.0.1:5432/nova_mcp npm run migrate

# 3. 以超级用户授权（每次迁移后都要重跑）
psql "postgres://postgres@127.0.0.1:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql

# 4. 应用只拿网关角色
cp -n .env.example .env
# 编辑 .env：DATABASE_URL=postgres://nova_gateway:...@127.0.0.1:5432/nova_mcp
# NOVA_DB_AUTO_MIGRATE=false，并填入 NOVA_MASTER_KEY
npm run dev
```

本机打开 <http://localhost:3927>。推荐直接用下面的 URL 配置 Agent；门户只用于查看状态、
查看授权和退出账号。数据库角色和视图隔离见
[docs/database-permissions.md](docs/database-permissions.md)。

> 首次登录会调用 `people.ensure_principal()` 创建不透明的 per-person 子角色。托管
> PostgreSQL 若禁止 `CREATEROLE`，登录会失败关闭；上线前先验证。

### 在 Agent 中完成第一次登录

把这段配置放进 Qoder、Claude Code、Codex 等支持 MCP OAuth 的 Host：

```json
{
  "mcpServers": {
    "nova": {
      "type": "http",
      "url": "http://localhost:3927/mcp"
    }
  }
}
```

不需要 `headers`，也不需要先打开门户。

Codex 使用 `~/.codex/config.toml`，写法是：

```toml
[mcp_servers.nova]
enabled = true
url = "http://localhost:3927/mcp"
```

> URL 必须指向完整的 MCP 端点 `/mcp`，不要填门户根地址 `http://localhost:3927`。
> Nova 会把 `resource` 精确校验为 `NOVA_PUBLIC_BASE_URL + NOVA_HTTP_PATH`；填根地址会得到
> `invalid_target`，而且 `POST /` 本身也不是 MCP 端点。

**如果 Host 会自动处理 OAuth（例如 Qoder）：** 首次连接时 Host 会收到 `401`，随后自动
打开浏览器，先显示 Nova 的南京大学登录页，登录成功后显示授权确认页。确认后回到 Host，
工具即可使用。不要把密码填进 Agent 对话，也不需要在 Qoder 里关闭自动认证。

**如果 Host 不自动处理 OAuth（例如 DSH）：** 把 URL 改成浏览器会话端点：

```json
{
  "mcpServers": {
    "nova": {
      "type": "http",
      "url": "http://localhost:3927/mcp?session=1"
    }
  }
}
```

然后在 Agent 中调用一次：

```text
nju_login
```

工具会返回一个类似 `http://localhost:3927/agent-login?state=nova_lgn_…` 的链接。在浏览器
打开它，输入南京大学学号和密码。页面显示「已登录，请回到 …」后关闭页面，回到 Agent
继续调用 `nju_status`、`nju_verify` 等工具即可。

浏览器会话端点上，第一次调用其他工具时如果还没登录，会得到带 `nju_login` 指引的
`AUTH_REQUIRED`，这是正常的；不需要为此修改配置。OAuth 端点不会创建匿名会话，未登录的
`initialize` 直接返回 `401`，由 Host 启动 OAuth。

> **先配置、后登录。** Host 里可以先放一个只有 URL 的模板，连接失败或工具提示未登录都
> 不影响随后登录。不要为了让模板“看起来完整”而填入假令牌。

### OAuth 流程发生了什么

1. Host 请求默认端点 `/mcp`，Nova 返回 `401` 和 `WWW-Authenticate`，其中包含
   `resource_metadata` 地址。
2. Host 读取受保护资源元数据和授权服务器元数据，动态注册一个公开客户端（DCR）。
3. Host 生成 PKCE `code_challenge`，打开 `/authorize`。
4. 浏览器没有登录时先显示南京大学登录页；登录成功后显示客户端名称、回调地址和权限，
   必须由用户点击「允许访问」。
5. Host 用授权码和 `code_verifier` 换取 access token + refresh token；授权码 5 分钟有效、
   一次性使用。
6. 后续 `/mcp` 请求带 `Authorization: Bearer nova_oat_…`；Nova 只保存令牌的 keyed HMAC
   哈希，不保存原始值。refresh token 每次使用都会轮换。

### Agent 会话流程发生了什么

浏览器会话端点 `/mcp?session=1` 专用于不能做 OAuth 的 Host。默认 `/mcp` 不会创建匿名会话。

1. Host 向 `/mcp?session=1` 发出 `initialize` 时，Nova 创建一个随机
   `Mcp-Session-Id`，数据库只保存它的 HMAC-SHA-256 哈希。
2. `nju_login` 生成 10 分钟有效、只能使用一次的浏览器链接，并把它绑定到这个 MCP 会话。
3. 浏览器完成 CAS 登录，Nova 取得 CASTGC，加密保存，并把 Agent 会话绑定到对应学号。
4. Host 后续请求自动带回 `Mcp-Session-Id`，Nova 据此找到用户；工具调用不再需要令牌。
5. 登录链接使用一次后立即失效；重复提交会返回“链接已失效”。

同一个用户可以在多个 Agent 中分别登录。OAuth 客户端和 Agent 会话各自独立，最终都指向
同一个南京大学账号和同一个 CAS 会话。

---

## Host 兼容边界

按 Host 的能力选择接入方式：

| Host 能力 | 端点 | 推荐方式 | 是否需要 `nju_login` |
| --- | --- | --- | --- |
| 支持 OAuth 2.1 / PKCE / DCR | `/mcp` | OAuth | 不需要；Host 自动弹窗 |
| 保留 `Mcp-Session-Id`，不强制 OAuth | `/mcp?session=1` | Agent 会话 | 需要调用一次 |

OAuth 不依赖 `Mcp-Session-Id`：每个请求都带 Bearer，适合无状态或多副本部署。Agent 会话
依赖 Host 在同一个 MCP 会话中保存并回传响应头；如果 Host 每次请求都重新 `initialize`，
会话登录无法工作。

协议层用官方 `StreamableHTTPClientTransport` 即可完成 `/mcp?session=1` 上的
`initialize → nju_login → 后续 tools/call`，标准 OAuth 客户端也能完成 `/mcp` 上的发现、
DCR、PKCE、授权码、刷新轮换和吊销。这不等于每个 Host 的产品实现都正确，仍建议在目标
Host 上做一次真实登录验证。

Host 重启后，内存中的 `Mcp-Session-Id` 可能丢失；此时 Host 会重新 `initialize`。如果使用
Agent 会话，用户需要再调用一次 `nju_login`；如果使用 OAuth，Host 会用 refresh token
自动恢复，用户通常无感。

---

## 接入方式

### A. URL-only + OAuth（推荐）

```json
{
  "mcpServers": {
    "nova": {
      "type": "http",
      "url": "https://nova.example.com/mcp"
    }
  }
}
```

- 首次连接自动发现授权服务器，注册公开客户端，PKCE S256，不需要 `client_secret`。
- 用户在浏览器登录南京大学账号，并在授权页明确确认；Nova 不会自动同意。
- access token 默认 1 小时；refresh token 默认 30 天，每次刷新轮换，旧 refresh token
  立即失效。
- 适用于 Qoder、Claude Code、Codex 等支持 MCP OAuth 的 Host，以各版本实测为准。
- 如果 Host 不会自动走 OAuth，改用方式 B 的 `/mcp?session=1`；默认 `/mcp` 不会创建匿名
  会话。

OAuth 端点：

| 路径 | 用途 |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` | 受保护资源元数据（`/mcp`） |
| `/.well-known/oauth-authorization-server` | 授权服务器元数据 |
| `/authorize` | 浏览器登录和授权确认 |
| `/token` | 授权码 / refresh token 换令牌 |
| `/register` | 动态客户端注册（DCR） |
| `/revoke` | 吊销 access / refresh token |

issuer 固定为 `NOVA_PUBLIC_BASE_URL`（不带末尾斜杠）；`resource` 固定为
`NOVA_PUBLIC_BASE_URL + NOVA_HTTP_PATH`。只接受精确匹配的 `resource`，不会为任意
audience 签发令牌。

### B. URL-only + Agent 会话

```json
{
  "mcpServers": {
    "nova": {
      "type": "http",
      "url": "https://nova.example.com/mcp?session=1"
    }
  }
}
```

- 必须带 `?session=1`；默认 `/mcp` 是 OAuth 端点，未登录的 `initialize` 会返回 `401`。
- 适用于不支持 OAuth、但支持 Streamable HTTP 且保留会话的 Host（如 DSH；以各版本
  实测为准）。
- 每个用户、每个 Agent 分别登录；URL 可以相同，身份由各自的会话决定。
- `nju_login` 是未登录时也公开的工具，专门用于发起浏览器登录。
- 登录完成后，Agent 可以继续使用原会话，不需要重启 Host 或改配置。

如果把同一个地址配置给了既不支持 OAuth、也不能保留 `Mcp-Session-Id` 的 Host，Nova 会
返回明确的 `AUTH_REQUIRED` / `SESSION_REQUIRED`，不会退回匿名或静态令牌访问。

---

## 受管 MCP 代理

Nova 也可以作为外部 MCP 的网关。管理员注册一个上游 MCP 后，它通过独立路径暴露：

```text
https://mcp.njunova.com/mcp/calendar
```

- 门户首页 `/` 是公开目录；`/apps/<slug>` 登录后按 Agent 或 OAuth 客户端安装/卸载，
  `/docs` 给出下游接入和验签示例。
- 每个请求重新检查安装记录；卸载立即撤销，并删除该用户在该 MCP 上属于这个 principal 的代理会话。
- 上游只收到 `Authorization: Bearer <短期 JWT>` 和 `X-Nova-MCP-Slug`；原始 Nova
  Authorization、Cookie、`Mcp-Session-Id` 都会被剥离。
- 上游的 `Mcp-Session-Id` 由 002 迁移中的 `nova.managed_mcp_sessions` 加密保存，客户端
  只看到网关自己的会话 ID。
- 下游用 `/.well-known/nova-jwks.json` 验签；断言包含 `sub`、`aud`、`scope`、`agent_id`、
  `nju_sub` 等，不包含姓名、CASTGC 或原始令牌。

注册示例：

```bash
npm run mcp:register -- \
  --slug calendar --name 校历 --audience calendar \
  --url https://calendar.example.edu/mcp \
  --scopes calendar:read,calendar:write \
  --attributes '{"affiliation":["student","faculty"]}'
```

完整字段、principal 隔离、JWT claims 和运维步骤见
[docs/managed-mcp.md](docs/managed-mcp.md)。

## 工具

所有工具都不返回 CASTGC、密码或任何原始令牌。

| 工具 | 作用 | 说明 |
| --- | --- | --- |
| `nju_status` | 查看当前用户、NJU 会话状态、最近校验时间、Agent 数量、OAuth 授权数 | 只读；需要已登录 |
| `nju_verify` | 主动向 CAS 校验当前会话 | 有效时更新校验时间；失效时返回重新登录链接 |
| `nju_whoami` | 重新确认 NJU 身份 | 返回 CAS 释放的属性，如学号、姓名、院系 |
| `nju_logout` | 退出南京大学账号 | 账号级：清除 CASTGC、所有 Agent 绑定和 OAuth 令牌 |
| `nova_identity_assertion` | 为已安装的受管 MCP 签发短期身份断言 | 只接受已注册且当前 principal 已安装的 audience；scope 必须是授权子集，见 [docs/managed-mcp.md](docs/managed-mcp.md) |
| `nju_login` | 发起浏览器登录 | 返回一次性链接；不要让用户在对话中发送密码 |

`nju_verify` 只验证会话并安排下一次检查，不会延长南京大学服务端的 CASTGC 有效期，也不会
用保存的密码自动重登。NJU 会话真正失效后，用户必须再次通过 `nju_login` 登录。

### 会话失效后的恢复

Agent 已经绑定账号、但南京大学会话失效时，`nju_login` 仍会返回新的浏览器链接；登录成功后
**原 Agent 会话继续有效**，不需要修改 Host 配置或重新 `initialize`。如果当前会话仍然
有效，`nju_login` 会提示已登录；要切换账号，先调用 `nju_logout`。

---

## 工作原理

### OAuth

OAuth 使用 MCP SDK 的授权服务器实现，遵循 MCP 的受保护资源发现约定：

- issuer 是 `NOVA_PUBLIC_BASE_URL`；`resource` 精确等于
  `NOVA_PUBLIC_BASE_URL + NOVA_HTTP_PATH`；
- 客户端通过 `/register` 动态注册，只支持公开客户端（`token_endpoint_auth_method=none`）
  和 PKCE S256，不保存 client secret；
- 授权码 5 分钟有效、只能消费一次，并与 client、redirect URI、PKCE challenge、resource
  绑定；兑换时必须提交与授权请求完全一致的 `redirect_uri`；
- access token 和 refresh token 都是 256 位随机不透明字符串，数据库只保存 keyed HMAC
  哈希；原始值只在响应中出现一次；
- refresh token 每次使用都会原子轮换，旧 token 立即吊销；重放旧 token 会失败；
- access token 直接映射到 `user_id`，不依赖 `Mcp-Session-Id`，因此无状态、多副本可用；
- OAuth 授权只在对应南大会话仍有效时可用：会话被 `nju_verify` 判定失效后，access token
  立即返回 `401`，refresh 返回 `invalid_grant`，Host 会重新弹出登录授权。这样 30 天的
  refresh token 不会让 Host 在 CAS 会话过期后永远不重新登录；
- `nju_logout` 会吊销该用户的所有 OAuth token。

授权页需要用户明确点击「允许访问」。Nova 不会自动批准，也不会把门户 Cookie 当作 MCP
访问令牌：Cookie 只用于确认浏览器里的南大登录身份，真正的 MCP 凭证是 OAuth token。
授权提交同样校验 Origin / Sec-Fetch-Site，跨站表单不能代替用户点击「允许」。

### Agent 会话

`initialize` 时 Nova 生成 `nova_sess_…`，作为 `Mcp-Session-Id` 返回。数据库里的
`nova.agent_sessions` 只保存这个值的 HMAC 哈希、客户端信息、创建/最近使用时间和过期时间。
`user_id` 在浏览器登录完成前为 `null`。

后续每个 `tools/call`：

1. Nova 读取 `Mcp-Session-Id`，计算哈希并查询未过期、未吊销的会话；
2. 如果会话已绑定用户且用户状态正常，注入该用户身份；
3. 如果会话未绑定，工具返回 `AUTH_REQUIRED`，`nju_login` 仍可使用；
4. 会话不存在或已过期时返回 404，Host 需要重新 `initialize`。

HTTP 处理是 stateless 的：没有进程内 transport 映射，多个副本可以共享同一个 PostgreSQL，
不需要 sticky session。登录状态在数据库里，不在某个副本的内存里。

### 登录绑定

`nju_login` 生成 `nova_lgn_…` 状态，数据库只存哈希，并记录它属于哪个 Agent 会话、过期
时间和请求来源。浏览器打开 `/agent-login?state=…` 后：

1. 页面显示请求方名称（如 `qoder`）和 10 分钟一次性警告；
2. 提交学号密码，Nova 在服务端完成 CAS 登录（包括滑块）；
3. 先用原子操作消费 state，再把 Agent 会话绑定到用户；
4. 设置门户 Cookie，显示成功页。

state 只能消费一次，并与 Agent 会话绑定；换成另一个会话的 state 不会串号。

### 账号与多用户

- 一个 CAS 主体对应一个 Nova 用户，以 `lower(username)` 唯一。
- 每个用户同时最多一个 live `nju_sessions` 行；再次登录会让旧会话 `superseded`，并清除
  旧 CASTGC。
- 一个用户可以有多个 OAuth 客户端授权和多个 Agent 会话；它们共享同一个 NJU 会话，但
  各自有独立凭证。
- `nju_logout` 清除该用户所有 OAuth 令牌、所有 Agent 绑定和 NJU 会话。Agent 会话本身
  仍可用于下一次 `nju_login`。

---

## 数据模型

所有表位于 `nova` schema：

| 表 | 内容 |
| --- | --- |
| `nova.users` | 一个 NJU 主体一行；`lower(username)` 唯一，`identity` 保存 CAS 释放的属性 |
| `nova.nju_sessions` | 加密的 CASTGC、状态、校验时间、保活退避；每个用户最多一个 live 会话 |
| `nova.agents` | 持久 Agent 名册；一个用户可有多行，`agent_sessions.agent_id` 指向它 |
| `nova.agent_sessions` | 每条 MCP 连接一行；只存 `Mcp-Session-Id` 的哈希，`agent_id` 指向持久 Agent |
| `nova.agent_login_requests` | 一次性浏览器登录 state；只存哈希，绑定到 `agent_sessions` |
| `nova.oauth_clients` | 动态注册的公开 OAuth 客户端；不存 client secret |
| `nova.oauth_authorization_codes` | 5 分钟一次性授权码；只存 keyed HMAC 哈希 |
| `nova.oauth_tokens` | OAuth access / refresh token；只存 keyed HMAC 哈希 |
| `nova.managed_mcps` | 受管 MCP 注册表；`slug`/`audience` 唯一，上游 URL 只在服务端使用 |
| `nova.managed_mcp_installations` | 按持久 Agent 或 OAuth 客户端的显式安装/授权；软撤销 |
| `nova.managed_mcp_sessions` | `/mcp/<slug>` 的代理会话；只存 token 哈希和加密后的上游会话 ID |
| `nova.events` | 登录、校验、退出、断言和受管 MCP 操作等审计事件；不含密码、CASTGC、令牌 |

NJU 会话状态：

- `active`：最近一次校验有效，保活任务会继续检查。
- `expired`：需要恢复/重新校验；再次登录会替代它。
- `invalid`：CAS 明确拒绝，需要用户重新登录。
- `logged_out` / `superseded`：已退出，或被同一用户的新登录替代。

Agent 会话被删除后，对应的登录 state 会级联删除；会话只是过期时，state 本身也已
过期、不能再使用。启动时和每小时还会清理超过过期时间 7 天的旧记录。

OAuth 授权码和令牌在过期 24 小时后清理；30 天未使用、且没有有效令牌或授权码的动态
注册客户端也会清理，避免匿名 DCR 请求让客户端表无限增长。

---

## 配置

完整注释见 [.env.example](.env.example)。最常用的变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 必填 | PostgreSQL 连接串，需 `postgres://` 或 `postgresql://` |
| `DATABASE_URL_FILE` | — | 从文件读取连接串；与 `DATABASE_URL` 二选一，适合 Docker secret |
| `NOVA_MASTER_KEY` | 必填 | 32 字节 base64/hex；或用 `NOVA_MASTER_KEY_FILE` |
| `NOVA_HTTP_HOST` / `NOVA_HTTP_PORT` | `127.0.0.1` / `3927` | 门户和 MCP 共用监听地址 |
| `NOVA_HTTP_PATH` | `/mcp` | Streamable HTTP 路径；必须以单个 `/` 开头，拒绝站点根路径、`..` 段和协议相对路径，末尾 `/` 会被规范化掉 |
| `NOVA_PUBLIC_BASE_URL` | 本地推导 | 用户访问的 public origin；公网必须 HTTPS |
| `NOVA_COOKIE_SECURE` | 跟随 public URL | HTTPS 下应为 `true` |
| `NOVA_PORTAL_SESSION_SECONDS` | `31536000`（1 年） | 浏览器门户登录 Cookie 有效期，范围 1 小时–365 天；只复用 Nova 登录态，不延长 CAS CASTGC |
| `NOVA_TRUST_PROXY` | `false` | 是否信任代理的客户端 IP 头 |
| `NOVA_DB_AUTO_MIGRATE` | `false` | 启动时自动迁移；迁移角色与运行时角色应分离，保持关闭 |
| `NOVA_DB_SSL` | `disable` | 云数据库通常设为 `require` |
| `NOVA_DB_SSL_REJECT_UNAUTHORIZED` | `true` | 保持开启；不要长期关闭证书校验 |
| `NOVA_PUBLIC_ALLOW_INSECURE` | `false` | 仅隔离开发环境允许非 HTTPS public URL |
| `NOVA_AGENT_SESSION_SECONDS` | `2592000`（30 天） | Agent 会话绝对有效期，范围 1 小时–90 天 |
| `NOVA_OAUTH_ACCESS_SECONDS` | `3600`（1 小时） | OAuth access token 有效期，范围 60 秒–30 天 |
| `NOVA_OAUTH_REFRESH_SECONDS` | `2592000`（30 天） | OAuth refresh token 有效期，范围 1 小时–365 天 |
| `NOVA_KEEPALIVE_VERIFY_SECONDS` | `600` | 会话校验间隔（最小 60 秒） |
| `NOVA_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

`NOVA_PUBLIC_BASE_URL` 未设置且监听回环地址时，自动推导为
`http://localhost:<port>`。非回环监听必须显式提供 HTTPS origin；只有隔离开发环境才可
用 `NOVA_PUBLIC_ALLOW_INSECURE=true` 放开。

> 门户、OAuth 授权页和 `/mcp` 共用同一个监听端口，不能单独关闭门户。

---

## 生产部署

Nova 是单个 stateless Node 进程：门户和 `/mcp` 共用同一个 HTTP 监听端口，所有持久状态
都在 PostgreSQL。多个副本使用相同的 `DATABASE_URL`、`NOVA_MASTER_KEY` 和
`NOVA_PUBLIC_BASE_URL` 即可；保活任务通过 PostgreSQL lease 抢占，不会重复校验同一会话。

### 1. 反向代理与 TLS

Agent 会话 ID、OAuth access/refresh token 和登录链接都是 bearer 凭证，公网必须使用 HTTPS。建议只监听回环地址，由
Caddy/Nginx 终止 TLS：

```caddyfile
nova.example.com {
    reverse_proxy 127.0.0.1:3927
}
```

```dotenv
NOVA_HTTP_HOST=127.0.0.1
NOVA_HTTP_PORT=3927
NOVA_PUBLIC_BASE_URL=https://nova.example.com
NOVA_COOKIE_SECURE=true
NOVA_TRUST_PROXY=true
```

- `NOVA_PUBLIC_BASE_URL` 必须是**纯 origin**：不能带路径、查询串或末尾斜杠。
- 只有在你信任反向代理会覆盖 `X-Forwarded-For` 时才设置 `NOVA_TRUST_PROXY=true`。
  否则登录限流会把所有用户看成同一个 IP；设置错误则可能被伪造来源绕过限流。
- 健康检查：`GET /healthz`。公网可以暴露，不包含敏感信息。

Nginx 的关键配置：

```nginx
location / {
    proxy_pass http://127.0.0.1:3927;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Streamable HTTP 使用普通请求/响应，不需要 WebSocket upgrade。

### 2. 数据库与最小权限

生产环境有三类数据库凭证，不能合并：

| 凭证 | 谁使用 | 权限 |
| --- | --- | --- |
| `nova_bootstrap` | 首次初始化、每次迁移后的 `db-grants` | 超级用户；不进入应用容器 |
| `nova_migrator` | 一次性 `migrate` 任务 | 拥有库/schema/表，执行 DDL；不进入应用容器 |
| `nova_gateway` | 应用运行时 | `nova` 业务表 DML；读本人 people 资料时可代理到 per-person 子角色；无 people 基表权限 |

Compose 已把三者拆成 `db`（初始化）、`migrate`、`db-grants` 和 `app`。应用配置：

```dotenv
DATABASE_URL=postgres://nova_gateway:...@db:5432/nova_mcp
NOVA_DB_AUTO_MIGRATE=false
# Compose 私有网络内的 db 不开 TLS；托管 PostgreSQL 改为 require
NOVA_DB_SSL=disable
```

升级流程（先备份）：

```bash
docker compose --env-file .env.docker up -d db
docker compose --env-file .env.docker run --rm migrate
docker compose --env-file .env.docker run --rm db-grants
docker compose --env-file .env.docker up -d app
```

`db-grants` 必须以 bootstrap 超级用户执行，因为它要在重复部署时把 people 函数/视图
从 NOLOGIN owner 收回来并重新授权；`nova_migrator` 只执行 `db/migrations/`。

手工/托管 PostgreSQL 的完整命令和验证 SQL 见
[docs/database-permissions.md](docs/database-permissions.md)。要点：

- 先以超级用户执行 `db/bootstrap.sql`，再以 `nova_migrator` 执行迁移，最后以超级用户
  执行 `db/grants.sql`。
- `people.ensure_principal()` 首次登录时会 `CREATE ROLE`；托管平台必须允许
  `CREATEROLE`，否则登录会失败关闭。
- `NOVA_DB_AUTO_MIGRATE=false` 很关键：应用角色没有 `schema_migrations` 写权限，也不应
  有 DDL 权限。

### 3. Docker 与云主机

`compose.yaml` 是单机/单云主机的完整栈：

- `db` 使用命名卷 `nova_pgdata`，**不发布端口**，只在 `backend` 网络可达。
- `app` 以非 root、只读根文件系统、`cap_drop: ALL` 运行，只有 `/tmp` 可写。
- 首次启动自动执行 `db/bootstrap.sql`、迁移和授权；之后 `docker compose up -d --build`
  会按依赖顺序重跑一次性任务。
- `.env.docker` 包含全部密码和 master key，权限设为 `600`，不提交、不打印。
- 反向代理只把 443 暴露到公网，`app` 端口默认绑定 `127.0.0.1:3927`。

云数据库（RDS/托管 PostgreSQL）场景不要把 `db` 服务暴露到公网；把连接串换成内网地址，
在应用环境设置 `NOVA_DB_SSL=require`，并用同样的 bootstrap/migrate/grants 顺序手工执行。
若云平台不提供超级用户，至少需要能创建角色、授予成员关系、`ALTER ... OWNER` 的维护账号；
否则 `db/grants.sql` 和首次登录都会失败。

### 4. 密钥与备份

`NOVA_MASTER_KEY` 用于加密 CASTGC、派生 OAuth/Agent 会话/登录 state 哈希和 Ed25519 签名密钥：

- 存放在 secret manager 或只读挂载文件，使用 `NOVA_MASTER_KEY_FILE` 可避免环境变量泄漏。
- **必须备份**。丢失后数据库中的 CAS 会话无法解密，所有 OAuth 令牌、Agent 会话和登录
  state 哈希也无法再校验。
- 不要在已有数据后随意更换；更换会让所有 OAuth 令牌和 Agent 会话失效，等同于让所有
  用户重新登录并重新授权。
- 数据库备份和 master key 分开保存；只有数据库备份无法恢复登录态。
- `.env` 已被 `.gitignore` 忽略，不要提交或粘贴到对话中。

---

## 安全模型

- **密码**：只在登录请求的内存中存在，用于按 CAS 页面规则加密提交；不写日志、不落库、
  不返回给 MCP 客户端。Nova 不提供“保存密码自动重登”。
- **CASTGC**：AES-256-GCM 加密，AAD 绑定会话 ID；只有持有 master key 的进程能解密。
- **Agent 会话**：`Mcp-Session-Id` 是 256 位随机 bearer 凭证；数据库只存 keyed HMAC
  哈希，带绝对过期时间和吊销状态。它和密码一样不能出现在 URL、日志或截图中。
- **登录 state**：10 分钟、一次性、绑定单个 Agent 会话；数据库只存哈希。页面会显示请求
  方名称，并提示只打开自己发起的链接。
- **OAuth 令牌**：access / refresh token 都是 256 位随机不透明字符串，数据库只保存 keyed
  HMAC 哈希；授权码 5 分钟、一次性；PKCE S256；公开客户端不保存 secret；refresh 每次
  轮换，重放旧 refresh token 会失败。OAuth 令牌随对应南大会话失效；`nju_logout` 会吊销
  全部 OAuth 令牌。
- **OAuth 授权**：必须由已登录用户在浏览器明确确认，Nova 不会自动同意；授权提交校验
  Origin / Sec-Fetch-Site，跨站表单无法代点；DCR 只接受 HTTPS 或回环 HTTP 回调地址；
  授权码与 client、redirect URI、PKCE challenge、resource 绑定，兑换时 redirect URI 必须
  完全一致。
- **门户**：HttpOnly、SameSite=Lax 的签名 Cookie；所有写操作校验 Origin / Sec-Fetch-Site；
  登录按 IP 限流；页面使用严格 CSP。门户 Cookie 只用于控制台和 OAuth 授权页，不等于
  MCP 身份。默认保留一年以便复用浏览器登录；共享设备或高安全场景应调短，或使用隐私窗口
  完成授权。
- **传输**：公网必须 TLS。反向代理、Host、日志系统都可能记录请求头，部署时要避免记录
  `Mcp-Session-Id`、`Authorization` 和登录链接。
- **权限**：OAuth 授权和 Agent 会话都是用户级凭证；调用 Nova 自身工具不做按工具的细粒度
  scope（该用户可调用全部 Nova 工具）。受管 MCP 则按 principal 单独安装，代理每次请求都
  校验安装；`nova_identity_assertion` 只为已安装的 audience 签发，且 scope 不能超过安装
  授权。安装是显式授权，不等同于南大身份本身。
- **数据库**：网关只有 `nova` DML 和 people 的固定函数；没有 people 基表 SELECT。需要读取本人 people 资料时，`Store.readSelfPerson` 在事务里 `SET LOCAL ROLE` 到不透明子角色，只读自己的 security-barrier 视图；当前尚未新增 MCP 资料读取工具。详见 [docs/database-permissions.md](docs/database-permissions.md)。

### 登录链接的钓鱼风险

`/agent-login?state=…` 本身是 bearer 链接。攻击者如果诱导你打开一个他生成的链接并完成
登录，你的账号可能被绑定到他的 Agent。页面会显示请求方名称并警告，但这不能替代用户判断：

- 只从你自己发起的 Agent 会话中打开链接；
- 不要点击别人转发的 `/agent-login` 链接；
- 发现异常时立即在门户「退出所有授权」，它会清除所有 OAuth 令牌和 Agent 绑定。

OAuth 授权页同样会显示客户端名称、回调主机和权限。只批准你主动发起、且回调地址属于你
正在使用的 Host 的请求；不要批准陌生客户端的授权。

### OAuth 客户端注册的风险

`/register` 是公开的动态注册端点，任何客户端都可以登记一个 `client_name` 和回调地址。
这不是身份认证，真正的安全边界是：

- 回调地址只允许 HTTPS 或回环 HTTP，不能是任意自定义 scheme；
- 授权码只能发往注册时登记的回调地址，且必须匹配 PKCE；
- 用户必须在授权页确认，页面会显示客户端名称和回调主机；
- token 只能用于本 Nova 的精确 `resource`，不能拿去访问其他 MCP；
- 数据库泄漏时只有哈希，不能还原 token。

如果部署面向不特定公众，仍建议在反向代理层对 `/register` 做速率限制，并监控异常注册量。

---

## 升级与迁移

升级前先备份数据库和 `NOVA_MASTER_KEY`。当前全新安装由空库基线
`db/migrations/001_init.sql` 和受管 MCP 迁移 `db/migrations/002_managed_mcp.sql`
组成；更早的 `002`–`011` 历史链已删除。每个已应用迁移都会校验 SHA-256，修改已
应用文件会被拒绝，以后改表只能追加新文件。旧库没有原地升级路径，见
[`db/migrations/README.md`](db/migrations/README.md)。

**全新部署**（空库）：

```bash
# 1. 集群级角色、数据库、schema（超级用户，只需一次）
psql -v ON_ERROR_STOP=1 -v db_name=nova_mcp -v migrator_password=... \
  -v gateway_password=... -v readonly_password=... -f db/bootstrap.sql
# 2. 建表（nova_migrator）；Docker 部署用 docker compose run --rm migrate
DATABASE_URL=postgres://nova_migrator:...@db:5432/nova_mcp npm run migrate:prod
# 3. 所有权与授权（超级用户）
psql "postgres://ADMIN@db:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql
```

**已有部署**：旧库的校验和与当前基线不同，`npm run migrate:prod` 会拒绝启动。确认可以
丢弃旧数据后，删除 `nova` / `people` schema（或换新库），重新执行上面的三步；不要直接
在生产库上重建而不备份。每次迁移批次后都要以 bootstrap 超级用户重跑 `db/grants.sql`，
否则函数/视图所有权、`SET LOCAL ROLE` 所需授权和 people 自助视图不会生效。

### 旧版本（v0.1 / v0.2）

当前版本 `0.3.0`（空库基线 `001_init.sql` + `002_managed_mcp.sql`）。旧的 `nova_conn_…` / `nova_pat_…` 配置会
得到 `401`，必须改为 OAuth（`/mcp`）或浏览器会话（`/mcp?session=1`）；旧令牌和旧库
都不迁移，也不会被恢复。Host 需要重新发现 OAuth 元数据，或重新 `initialize` 获取新的
`Mcp-Session-Id`。

---

## 开发与测试

```bash
npm run arch:check       # 模块边界；npm test 会先自动跑一次
npm run typecheck        # src + test
npm test                 # 单元测试，不需要数据库
npm run test:integration # 需要 NOVA_TEST_DATABASE_URL 指向一次性测试库
npm run build
```

单元测试覆盖配置解析与校验、AES-GCM 密钥封装、签名 Cookie、令牌与指纹、错误脱敏、
HTML 转义，以及一份基线的校验和快照。集成测试在一次性库上验证 `001_init.sql` 能从空白库
建成当前模型；没有设置 `NOVA_TEST_DATABASE_URL` 时整组跳过，不会假绿。

登录、并发会话、OAuth 轮换等端到端用例目前不在仓库里。补测试时放进 `test/integration/`，
并使用独立的一次性库；**不要指向生产库**。

---

## 排障

| 现象 | 处理 |
| --- | --- |
| 默认 `/mcp` 的 `initialize` 返回 401 | 这是 OAuth 的正常入口；Host 应自动发现并打开授权页。不会 OAuth 的 Host 改用 `/mcp?session=1` |
| `/mcp?session=1` 工具返回 `AUTH_REQUIRED` | 当前 Agent 尚未登录；调用 `nju_login` |
| OAuth 浏览器页 404 / 无法发现 | 用与 `NOVA_PUBLIC_BASE_URL` 完全相同的主机名访问；旧进程需要重启以加载新的构建 |
| OAuth 返回 `invalid_target` | Host 的 MCP URL 必须是完整端点（默认 `http://localhost:3927/mcp`），不能填门户根地址；再检查 `resource` 是否与 `NOVA_PUBLIC_BASE_URL + NOVA_HTTP_PATH` 一致、反向代理是否改写 Host/协议，或 Host 是否缓存了旧元数据 |
| OAuth 返回 `invalid_grant` / 刷新失败 | 授权码已过期或已使用，或 refresh token 已被轮换/吊销；重新授权。不要重放旧 refresh token |
| OAuth 授权页反复要求登录 | 检查浏览器是否禁用 Cookie，以及 `NOVA_COOKIE_SECURE` 与访问协议是否匹配 |
| `nju_login` 返回 `SESSION_REQUIRED` | 当前是默认 `/mcp` 端点，没有匿名会话；改用 OAuth，或把 URL 换成 `/mcp?session=1` |
| 后续请求返回 404 “MCP session not found or expired” | 会话过期或被删除；让 Host 重新 `initialize`，再调用 `nju_login`（仅 `?session=1`） |
| 登录链接返回“已失效” | 链接已使用或超过 10 分钟；回到 Agent 重新调用 `nju_login` |
| 门户登录成功，但 Agent 仍未授权 | 门户登录不等于 Agent 绑定；在每个 Agent 中调用一次 `nju_login` |
| 工具返回 `NO_ACTIVE_SESSION` | NJU 会话尚未建立或已失效；调用 `nju_login`，必要时先 `nju_verify` |
| `nju_login` 提示已登录，但会话实际不可用 | 先 `nju_verify` 让 Nova 标记失效，再 `nju_login`；或直接 `nju_logout` 后重登 |
| 门户登录后立刻跳回 `/login` | 检查 `NOVA_PUBLIC_BASE_URL` 与浏览器地址是否同源、HTTPS 下 `NOVA_COOKIE_SECURE` 是否为 `true` |
| Firefox 提示“请求来源无效” | 用 `NOVA_PUBLIC_BASE_URL` 中的主机名访问，不要混用 `127.0.0.1` 和 `localhost`；不要用 `no-referrer` 策略覆盖响应头 |
| 反向代理后所有请求同一 IP / 限流异常 | 正确设置 `NOVA_TRUST_PROXY`，并确保代理覆盖 `X-Forwarded-For` |
| `CAS_UNREACHABLE` | 服务器无法访问 `authserver.nju.edu.cn`，检查 DNS、出站 443 和代理 |
| `CAS_CAPTCHA_FAILED` | 滑块验证失败；稍后重试。Nova 会在服务端自动求解，不需要用户操作 |
| `CAS_LOGIN_REJECTED` | 直接显示 CAS 返回的原始提示（如密码错误、账号锁定）；没有提示时显示通用失败说明 |
| `CAS_SERVICE_REJECTED` | 直接显示 CAS 服务页的原始提示；按提示检查 `NOVA_CAS_SERVICE` 是否已注册 |
| 启动时报 `EADDRINUSE` | 同一端口已有 Nova 实例；停掉旧进程或换端口 |
| 迁移报 checksum 不一致 | 不要改已应用基线；旧库重建，或使用与代码匹配的数据库 |
| 浏览器直连 `/mcp` 被 CORS 拒绝 | Nova 只允许门户同源；改由服务端 MCP Host 连接 |

> Agent 会话 ID 和登录链接都是凭证。不要把门户生成的 JSON、`Mcp-Session-Id` 或
> `/agent-login` 链接发到公开聊天、Issue 或日志中。
