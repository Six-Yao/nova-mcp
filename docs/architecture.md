---
date: 2026-11-30
status: current
code:
  - src/core/api.ts
  - src/persistence/api.ts
  - src/auth/api.ts
  - src/oauth/api.ts
  - src/portal/api.ts
  - src/mcp/api.ts
  - src/server/api.ts
  - src/index.ts
  - scripts/check-architecture.mjs
---

# Architecture

## 是什么

Nova 是南京大学统一身份认证的 MCP 网关。它把有状态、有协议细节的 CAS 登录封装成
标准 MCP 身份服务，并让第三方 MCP 在不接触密码、CASTGC 和门户 Cookie 的前提下，
按用户授权访问南大身份与数据。

系统按四个面理解：

| 面 | 职责 | 现状 |
| --- | --- | --- |
| 身份面 | CAS 登录、NJU 会话、Agent 会话、OAuth 2.1、身份断言 | 已实现 |
| 受管 MCP 面 | 注册、安装、按 principal 隔离、`/mcp/<slug>` 代理 | 已实现 |
| 数据面 | 按用户取数、规范化资源、scope、缓存与审计 | 目标，见 `data-plane.md` |
| 控制面 | 门户、dashboard、安装页、CLI、开发者文档、审计 | 已实现 |

设计目标：

- Host 只配置一个 URL；用户浏览器完成登录和授权，配置里不出现密码或长期 token。
- 每个用户、每个 Host / OAuth 客户端独立授权，凭证不能跨 principal 冒充。
- 下游 MCP 永远拿不到 CASTGC、门户 Cookie、Nova access token；只拿到短期断言或
  数据面 token。
- 南大数据按需取用，不在断言或安装时预推送；数据 schema 由适配器/领域拥有，核心
  不维护全局数据本体。

## 边界与依赖

依赖边（源模块 → 允许 import 的模块）：

```text
index.ts    → 全部模块（只装配，不写业务）
server      → core, auth, oauth, portal, mcp, data（data 目标）
mcp         → core, auth, oauth
data        → core, persistence（目标）
portal      → core, auth
oauth       → core, persistence, portal
auth        → core, persistence
persistence → core
core        → 无
```

`data` 需要的用户会话能力由组合根注入，不形成 `data → auth` 的源码依赖。

| 模块 | 目录 | 公开入口 | 负责 | 允许依赖 |
| --- | --- | --- | --- | --- |
| core | `src/core/` | `api.ts` | 领域词汇、配置、错误、日志、令牌、HTTP、密码学 | 无 |
| persistence | `src/persistence/` | `api.ts` | PostgreSQL、SQL、迁移、事务、端口 | core |
| auth | `src/auth/` | `api.ts` | CAS、NJU 会话、Agent 会话、保活、受管 MCP 授权与断言 | core, persistence |
| oauth | `src/oauth/` | `api.ts` | OAuth 2.1、DCR、PKCE、code/token、refresh 轮换 | core, persistence, portal |
| portal | `src/portal/` | `api.ts` | 浏览器登录、dashboard、安装页、HTML 外壳 | core, auth |
| mcp | `src/mcp/` | `api.ts` | MCP 工具、身份裁决、Streamable HTTP、受管代理 | core, auth, oauth |
| data | `src/data/`（目标） | `api.ts` | 南大数据面：资源注册、适配器、规范化、缓存、审计 | core, persistence |
| server | `src/server/` | `api.ts` | HTTP 监听、路由、生命周期 | core, auth, oauth, portal, mcp, data |
| composition | `src/index.ts` | — | 只做装配和进程生命周期 | 全部 |

跨模块只能 import 对方的 `api.ts`。`scripts/check-architecture.mjs` 把这条约定变成
可执行门禁，并检查 `pg` 归属、模块环和未注册目录。新增 `data` 模块时必须同步更新
该脚本的模块清单和依赖矩阵。

## 请求生命周期

### OAuth

```text
Host ── /mcp 无 token ──► 401 + protected-resource metadata
     ── /register ──────► DCR 公开客户端 + PKCE S256
     ── /authorize ─────► 浏览器 CAS 登录 + 用户同意
     ── /token ─────────► access / refresh（库中只存 keyed HMAC）
     ── /mcp + Bearer ──► OAuthService.authenticate → AuthContext
```

access token 每次校验都要求用户仍有 active 南大会话；refresh 严格轮换，旧值在事务中
吊销；登出会吊销该用户全部 OAuth token 和 Agent 绑定。

### Agent 会话

```text
Host ── initialize /mcp?session=1 ──► 创建 agent_sessions 行，返回 Mcp-Session-Id
     ── nju_login ────────────────► 一次性 nova_lgn_… 链接
     ── 浏览器 /agent-login ──────► CAS 登录，state 原子消费
     ── 后续 /mcp + Mcp-Session-Id ► 解析绑定用户
```

`Mcp-Session-Id` 是 Nova 自己的 `agent_sessions` 行，不是 SDK 协议会话；SDK transport
使用 `sessionIdGenerator: undefined`。

### 门户 Cookie

`/login` 成功后设置签名的 `nova_portal` Cookie，只用于门户和 OAuth 授权页。它不是
`/mcp` 凭证，也不能访问受管 MCP 代理。

### 受管 MCP 代理

```text
Host ── /mcp/<slug> ──► OAuth 或已绑定 Agent 会话
                       ──► authorizeManagedMcp：active 会话 + 未撤销安装 + 身份属性
                       ──► 签 aud=<audience> 的短期断言
                       ──► 上游只收到断言和协议头
上游 ── Mcp-Session-Id ──► AES-GCM 封存到 managed_mcp_sessions
```

客户端 `Authorization`、Cookie、`Mcp-Session-Id` 不会转发给上游；卸载会软撤销安装
并删除该 principal 的代理会话。完整契约见 [`managed-mcp.md`](./managed-mcp.md)。

### 数据读取（目标）

```text
上游 MCP ── 工具执行 ──► GET /nju/v1/resources/:namespace/:resource
                          Authorization: Bearer <data token>
                       ──► data 模块验签、复检安装/会话/scope
                       ──► adapter 用该用户 active 会话取数
                       ──► 返回薄信封，核心不解释 data 字段
```

数据面只接受已注册 namespace 和受控参数；不接受任意 URL；缓存按用户隔离。完整契约
见 [`data-plane.md`](./data-plane.md)。

## 关键决策

- **一个模块一个 `api.ts`。** 公开的是粗粒度能力，不是内部 repository、SQL builder
  或页面片段。新增跨模块能力前先判断调用方是否真的需要这个动词。
- **契约注入打断环。** `auth` 和 `oauth` 互不 import：`OAuthGrantAdmin` 和
  `SessionLookup` 定义在 `core/contracts.ts`，由组合根注入。数据面同样通过
  `NjuSessionAccess` 获取用户会话，不 import CAS 内部。
- **持久化分层。** `query.ts` 是执行器/builder，`statements/` 是唯一写 SQL 的地方，
  `store.ts` 只编排事务、锁顺序和端口实现。
- **身份只来自凭据。** 不从工具参数、User-Agent、client name 推断人；`client_name`
  只是 Agent 的应用标签。
- **受管 MCP 是身份代理，不是数据通道。** 上游拿到的是短期断言，不是 CASTGC 或
  Nova token；数据必须另走数据面。
- **数据面是拉取，不是推送。** 课表等数据动态变化，按需取数比安装时快照更可靠；
  断言只授权实时访问，不授权长期保存。
- **数据 schema 归适配器，不归核心。** 核心只认 namespace、resource、scope 和薄
  信封；每个适配器拥有自己的领域字段和版本。
- **scope 按域。** 例如 `nju-academic:read` 覆盖课表、考试、成绩，避免一个功能一个
  scope 的爆炸。
- **无全局单例。** 依赖显式传参、可实例化，只有 `src/index.ts` 装配。

## 持久化分层

```text
pool.ts / migrate.ts        连接与 schema 生命周期
        │
query.ts                    与业务无关的 SQL 执行器、CRUD builder、QueryBuilder
        │
schema.ts + statements/*    TABLES 和按领域分组的语句工厂
        │
store.ts                    事务、锁顺序、跨语句编排；实现 api.ts 的端口
```

- `statements/{users,people,sessions,agents,oauth,managedMcp,events}.ts` 是 SQL 的
  唯一归属地。
- `store.ts` 不拼 SQL，只选择语句、控制事务和传参。
- 应用模块拿到的是 `AuthStore` / `OAuthStore` 这类聚合端口，不是通用
  `select(table, where)`。
- 现有 `001_init.sql` 是空库基线；上线后只追加新迁移，不改已应用文件；校验和由
  `nova.schema_migrations` 强制。

数据库角色、people 隔离和授权顺序见 [`database-permissions.md`](./database-permissions.md)。

## 当前与目标

| 能力 | 状态 | 权威文档 |
| --- | --- | --- |
| CAS 登录、NJU 会话、保活 | 已实现 | `src/auth/README.md`、`invariants.md` |
| OAuth 2.1、DCR、PKCE、refresh 轮换 | 已实现 | `src/oauth/README.md`、`invariants.md` |
| Agent 会话与一次性登录绑定 | 已实现 | `src/auth/README.md`、`code-reading-guide.md` |
| 受管 MCP 注册、安装、代理、断言 | 已实现 | `managed-mcp.md` |
| 数据面资源注册与适配器 | 目标 | `data-plane.md` |
| `docs:check` 文档门禁 | 目标 | `docs/AGENTS.md` |

## 曾经否决的方案

- **单体模块或共享 `utils`。** 会让 HTTP、CAS、SQL、页面和适配器混在一起，破坏
  `arch:check` 能表达的边界。
- **`auth` 与 `oauth` 直接互相 import。** 形成环，且把会话和授权服务器的生命周期
  绑死；改用窄契约注入。
- **把数据塞进身份断言。** JWT 体积、时效、隐私和 schema 耦合都不可控；断言只表达
  身份和授权。
- **把 CASTGC 或门户 Cookie 转给上游 MCP。** 上游一旦泄露就拥有用户全部校内权限；
  违反 `invariants.md`。
- **在 Nova 里为每种数据注册一个 MCP 工具。** `tools.ts` 会变成数据本体表，第三方
  无法自助扩展；数据面用通用 resource 路由。
- **建立全局 `Course` / `Grade` / `Exam` 统一模型。** 不同校内系统的语义和版本节奏
  不一致；每个适配器拥有自己的 schema，核心只认信封。
- **开放通用 HTTP 代理给第三方。** 等于把浏览器能力和 SSRF 面交出去；只允许适配器
  注册的 namespace 和受控参数。
- **一次性重写身份面。** 现有 OAuth、Agent 会话和受管代理是稳定资产；数据面按
  [`data-plane.md`](./data-plane.md) 的契约接入。

## 已知边界

- 受管 MCP 的上游 URL 由管理员配置，属于受信配置；代理没有通用 SSRF 防护，生产环境
  仍应阻止访问内网/元数据地址。
- OAuth 资源元数据仍是单个 `/mcp` 资源；`/mcp/<slug>` 的隔离依赖代理层的安装检查，
  不是每个 slug 一套 OAuth 资源。
- 限流器是进程内内存实现；多副本部署需要在反向代理或共享存储层补限流。
- `SessionService` 仍是 auth 的核心类；拆分时按“Agent 会话 / 账号会话 / CAS 刷新”
  切，不按文件行数机械切。
- 数据面尚未实现；`src/data/`、数据 token、resource discovery 和 `docs:check` 都
  还没有落地。
