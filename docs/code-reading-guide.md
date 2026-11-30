---
date: 2026-11-30
status: current
code:
  - src/core
  - src/persistence
  - src/auth
  - src/oauth
  - src/portal
  - src/mcp
  - src/server
  - src/index.ts
---

# Code Reading Guide

## 是什么

这份指南给第一次进入仓库的维护者。行数会变，模块边界和方法名比行号稳定；结构细节
以 [`architecture.md`](./architecture.md) 为准，安全底线以
[`invariants.md`](./invariants.md) 为准。

四个结论：

1. 不要顺序读整个 `src/`。先确定负责的模块，只读该模块 + 它依赖的 `api.ts`。
2. `dist/` 不用读；它是构建产物，排障时用 sourcemap 映射回 `src`。
3. 按请求生命周期读：HTTP → 模块 `api.ts` → 领域服务 → persistence 端口 → SQL。
4. SQL 只在 `persistence`。其他模块出现 `SELECT`/`INSERT` 就是边界破了。

## 阅读顺序

| 角色 | 顺序 |
| --- | --- |
| 新维护者 | 本文件 → `architecture.md` → 目标模块 `README.md` / `api.ts` → `invariants.md` |
| 改身份/OAuth | `architecture.md` → `auth/README.md` → `oauth/README.md` → `invariants.md` |
| 改受管 MCP | `managed-mcp.md` → `mcp/proxy.ts` → `auth/sessionService.ts` |
| 改数据面 | `data-plane.md` → `architecture.md` → 目标模块 `api.ts` |
| 改数据库 | `database-permissions.md` → `persistence/README.md` → 迁移/测试 |

## 项目模型

Nova 把有状态、有协议细节的南大 CAS 登录包装成 MCP 可调用的身份服务，并在此之上
代理第三方 MCP。当前有三个已实现的请求面和一个目标数据面：

| 面 | 入口 | 结果 |
| --- | --- | --- |
| OAuth | `/mcp` + Bearer | `AuthContext` |
| Agent 会话 | `/mcp?session=1` + `Mcp-Session-Id` | 绑定用户 |
| 受管代理 | `/mcp/<slug>` | 短期断言 + 上游转发 |
| 数据面（目标） | `/nju/v1/resources/...` | 规范化南大数据 |

只有两种 MCP 请求凭证：

| 凭证 | 谁签发 | 存哪 | 失效后 |
| --- | --- | --- | --- |
| OAuth access / refresh token | `/token`（DCR + PKCE） | `nova.oauth_tokens`（只存 HMAC） | 401 / `invalid_grant` → Host 重新授权 |
| Agent 会话 `Mcp-Session-Id` | `initialize`（仅 `?session=1`） | `nova.agent_sessions`（只存 HMAC） | 404 → Host 重新 `initialize` |

门户 Cookie 是第三种东西：只证明浏览器里的 Nova 登录态，用于门户和 OAuth 授权页，
不是 MCP 访问令牌，也不是数据面凭证。

## 分层路线

| 层 | 位置 | 读法 |
| --- | --- | --- |
| L0 共享内核 | `core/{domain,contracts,errors,logger,config,token,http,crypto}` | 精读；这是全项目词汇表 |
| L1 持久化 | `persistence/{pool,migrate,query,schema,statements,store,api}` | `query` 看执行器/builder，`statements` 按领域看 SQL，`store` 看事务 |
| L2 CAS 协议 | `auth/cas/*` | 精读 `client`；`slider` 可延后 |
| L3 领域服务 | `auth/{sessionService,types,scheduler,sessionState,create}` | 精读 `sessionService`；`create` 是模块装配 |
| L4 协议面 | `mcp/*`、`oauth/*`、`portal/*`、`data/*`（目标） | 按需，从路由入口查 |
| L5 组合 | `server/http.ts`、`index.ts` | 精读，理解路由和依赖注入 |

### persistence 的四层

`query.ts` 是与业务无关的 SQL 执行器、CRUD builder 和 db-bound `QueryBuilder`；
`schema.ts` 只放 `TABLES`；`statements/` 按领域分 `users`、`people`、`sessions`、
`agents`、`oauth`、`managedMcp`、`events`。`createStatements(db)` 把这些定义绑到
一个连接上，`store.ts` 只编排事务、锁顺序和传值。

表名和字段以 `persistence/types.ts` 与迁移为准；不要为了“读完”去背所有迁移。

### data 的预期分层（目标）

```text
api.ts            HTTP 边界：验签、复检、错误形状
registry.ts       namespace/resource -> adapter
envelope.ts       统一响应/错误信封
adapters/*        领域适配器：参数校验、取数、规范化
```

数据面不直接访问 CAS，也不 import `pg`；用户会话通过 `NjuSessionAccess` 注入，
缓存/审计通过 persistence 端口。详见 [`data-plane.md`](./data-plane.md)。

## 请求路径

### OAuth

1. Host 请求 `/mcp`，无 token → 401 挑战；
2. Host 发现 `/.well-known/oauth-protected-resource/mcp` 和授权服务器元数据；
3. `/register` 动态注册公开客户端，PKCE S256；
4. 浏览器 `/authorize` 完成南大登录并显式同意；
5. `/token` 换 access / refresh token；
6. 后续请求带 `Authorization: Bearer nova_oat_…`，Nova 校验哈希、用户和南大会话状态；
7. refresh 时原子轮换，`nju_logout` 吊销该用户全部 OAuth token。

入口：`oauth/app.ts` → `oauth/service.ts`；浏览器登录由 `SessionService` 通过
`core/contracts.ts` 的 `BrowserLogin` 注入。

### Agent 会话

1. `initialize` 创建 `nova.agent_sessions` 行，返回 `Mcp-Session-Id`；
2. 未绑定用户时，`nju_login` 生成一次性 `nova_lgn_…` 链接；
3. 浏览器 `/agent-login?state=…` 完成 CAS 登录；
4. state 原子消费，Agent 会话绑定到用户；
5. Host 后续请求带 `Mcp-Session-Id`，Nova 找到用户。

入口：`mcp/http.ts` → `auth/sessionService.ts`；页面在 `portal/http.ts`。

### 门户 Cookie

`/login` 成功后设置签名的 `nova_portal` Cookie（HttpOnly、SameSite=Lax）。它只用于
门户和 OAuth 授权页的浏览器身份，不是 `/mcp` 凭证。默认一年，可用
`NOVA_PORTAL_SESSION_SECONDS` 调整；它不会延长 CAS CASTGC 的寿命。

入口：`portal/http.ts`；页面在 `portal/pages.ts`。

### 受管 MCP

`/mcp/<slug>` → OAuth/Agent 身份 → `SessionService.authorizeManagedMcp` → 注入断言 →
上游。上游会话 ID 加密存放在 `nova.managed_mcp_sessions`，客户端只看网关会话。门户
目录和安装页在 `portal/pages.ts` / `http.ts`。完整契约见
[`managed-mcp.md`](./managed-mcp.md)。

### 数据面（目标）

代理签身份断言 + data token；上游用 data token 调 `/nju/v1/resources/...`；数据面
验签、复检安装/会话/scope，adapter 用用户会话取数，返回薄信封。完整契约见
[`data-plane.md`](./data-plane.md)。

## 常用入口

| 想做什么 | 先看 |
| --- | --- |
| 改工具 schema / 文案 | `mcp/tools.ts`、`mcp/context.ts` |
| 改 HTTP 身份裁决 | `mcp/http.ts` |
| 改 OAuth | `oauth/service.ts`、`oauth/app.ts`、`oauth/provider.ts` |
| 改门户页面 | `portal/pages.ts` 的导出签名，跳过 HTML 正文 |
| 改共享 HTML 外壳 | `portal/pages.ts` 的 `layout`；OAuth 只通过 `portal/api.ts` 使用 |
| 查某条 SQL | 先到 `persistence/statements/<领域>.ts`，再到 `store.ts` 看调用点 |
| 改 CAS 行为 | `auth/cas/client.ts`，再看 `auth/cas/{html,cookieJar}.ts` |
| 查保活 | `auth/scheduler.ts` + `sessionService.refreshSession` + `store.claimDueSession` |
| 改 HTTP 路由/生命周期 | `server/http.ts`；业务处理放对应模块 |
| 加数据库迁移 | 新建 `db/migrations/0NN_*.sql`，不要改已应用的迁移 |
| 加数据源 | `data/adapters/<domain>.ts`；先读 `data-plane.md` |

### 迁移规则

`runMigrations()` 把每个文件的 SHA-256 存在 `nova.schema_migrations`。当前全新安装由
空库基线 `001_init.sql` 和受管 MCP 迁移 `002_managed_mcp.sql` 组成；任何已应用文件都
不要修改，否则启动会报 `Migration ... was modified after being applied`。删表/删列/
删数据只能追加新的 `0NN_*.sql`；旧库不能靠基线升级，只能重建。

## 测试怎么读

```bash
npm test                 # 单元测试，不需要数据库
npm run test:integration # 需要 NOVA_TEST_DATABASE_URL 指向一次性 PostgreSQL
npm run test:all
```

| 文件 | 覆盖 |
| --- | --- |
| `test/unit/core-config.test.ts` | 配置默认值、必须项、HTTPS/Cookie/路径校验、密钥格式、DSN 脱敏 |
| `test/unit/core-crypto.test.ts` | AES-GCM 封装、签名 Cookie、令牌/指纹/HMAC |
| `test/unit/core-errors.test.ts` | `NovaError` → 公开错误的脱敏边界 |
| `test/unit/portal-pages.test.ts` | 门户 HTML 转义 |
| `test/unit/migrations.test.ts` | 已应用迁移的校验和快照；新增迁移必须同步更新 |
| `test/integration/schema.test.ts` | 空白库由 `001_init.sql` 建成当前模型；无 `NOVA_TEST_DATABASE_URL` 时 skip |

单元测试只碰纯函数和内存对象；集成测试只连 `NOVA_TEST_DATABASE_URL`，并会执行迁移，
**不要指向生产库**。登录、并发会话、OAuth 轮换等端到端用例尚未随仓库提供，需要时在
`test/integration/` 下补，并复用 `package.json` 里的脚本。

## 高频误读

1. **以为 `Mcp-Session-Id` 是 SDK 协议会话。** SDK 侧 `sessionIdGenerator: undefined`，
   这个头是 Nova 自己的 `agent_sessions` 行。
2. **以为门户 Cookie 能访问 `/mcp`。** 不能。`/mcp` 只认 OAuth access token 或
   `?session=1` 的 Agent 会话。
3. **以为 `nova_identity_assertion` 可以给任意 audience 签发。** 只接受已注册、且
   当前 Agent/OAuth 客户端已安装的 audience；scope 也必须是安装授权的子集。
4. **以为身份断言里会有课表。** 断言只表达身份和 scope；数据走数据面。
5. **以为新增数据源要改 `mcp/tools.ts`。** 不。数据源是 adapter，Nova 的工具表保持
   常数。

## 不要读 / 不要碰

| 路径 | 说明 |
| --- | --- |
| `dist/` | 构建产物，看 `src` |
| `.scratch/` | 本地一次性 PostgreSQL、抓包和实验数据，已 gitignore；不要提交或打包 |
| `.env`、`.env~`、`..env.un~` | 本地密钥和编辑器备份；不要读取、提交或粘贴 |
| `ref/` | 参考材料，不是运行时代码 |

配置以 `.env.example` 和 `core/config.ts` 为准。公开部署必须 HTTPS；
`NOVA_MASTER_KEY` 必须独立备份，丢失后数据库里的 CASTGC 和所有令牌哈希都无法恢复。

## 曾经否决的方案

- 从 `src/index.ts` 顺序读到底。会被装配细节淹没，先读模块边界更快。
- 从 `dist/` 反推源码。构建产物没有边界信息，sourcemap 只用于排障。
- 先读所有迁移再读代码。迁移数量会增长，按当前领域查即可。
- 把 `src/<module>/README.md` 当成架构文档。它只是模块导览，权威说明在 `docs/`。
