# Nova MCP 代码阅读指南

> 给第一次进入仓库的维护者。行数会变，模块边界和方法名比行号稳定。
> 结构细节见 [`architecture.md`](./architecture.md)，安全底线见 [`invariants.md`](./invariants.md)。

## 0. 先说四个结论

1. **不要顺序读整个 `src/`。** 先确定自己负责的模块，只读该模块 + 它依赖的 `api.ts`。
2. **`dist/` 不用读。** 它是 `tsc -p tsconfig.json` 的产物，排障时用 sourcemap 映射回
   `src`。
3. **按请求生命周期读。** 目录按职责切分，实际链路是 **HTTP → 模块 api → 领域服务 →
   persistence 端口 → SQL**。
4. **`persistence` 内部才是 SQL。** `query.ts` 是通用执行器/builder，`statements/` 是唯一
   写 SQL 的地方，`store.ts` 只编排事务和锁。其他模块不应出现 `SELECT`/`INSERT`。

---

## 1. 项目模型（一分钟版）

一句话：**把有状态、有协议坑的南大 CAS 登录，包装成 MCP 可调用的身份服务。**

Nova 只接受两种 MCP 请求凭证：

| 凭证                         | 谁签发                          | 存哪                               | 失效后                                |
| ---------------------------- | ------------------------------- | ---------------------------------- | ------------------------------------- |
| OAuth access / refresh token | `/token`（DCR + PKCE）          | `nova.oauth_tokens`（只存 HMAC）   | 401 / `invalid_grant` → Host 重新授权 |
| Agent 会话 `Mcp-Session-Id`  | `initialize`（仅 `?session=1`） | `nova.agent_sessions`（只存 HMAC） | 404 → Host 重新 `initialize`          |

浏览器门户 Cookie 是第三种东西：只证明浏览器里的 Nova 登录态，用于门户和 OAuth 授权页，
**不是 MCP 访问令牌**。

九张业务表，全部在 `nova` schema（另有 `nova.schema_migrations`）：

```text
users ──┬─ nju_sessions              （每用户最多 1 个 live，CASTGC 用 AES-GCM 封存）
        ├─ agents ── agent_sessions ── agent_login_requests（一次性 state）
        └─ oauth_clients ───────── oauth_authorization_codes / oauth_tokens
events                                （审计，不含秘密）
```

### 模块依赖图（阅读顺序）

```text
                         index.ts  ← 唯一装配点
                             │
        ┌──────────────┬─────┴──────┬──────────────┐
        ▼              ▼            ▼              ▼
   persistence       auth         oauth          server
        │              │            │              │
        ▼              ▼            ▼              ├──► mcp
      core ◄───────────┴────────────┴──────────────┤
                                                   └──► portal
```

规则：跨模块只能 import 对方的 `api.ts`；`core` 不依赖任何模块；`persistence` 是唯一能
import `pg` 的模块。完整矩阵和自动检查见 `architecture.md`。

---

## 2. 分层阅读路线

| 层            | 位置                                                                 | 读法                                                               |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| L0 共享内核   | `core/{domain,contracts,errors,logger,config,token,http,crypto}`     | **精读**；这是全项目词汇表                                         |
| L1 持久化     | `persistence/{pool,migrate,query,schema,statements/,store,api}`      | `query` 看执行器/builder，`statements` 按领域看 SQL，`store` 看事务 |
| L2 CAS 协议   | `auth/cas/*`                                                         | **精读** `client`；`slider` 可延后                                 |
| L3 领域服务   | `auth/{sessionService,types,scheduler,sessionState,create}`          | **精读** `sessionService`；`create` 是模块装配                     |
| L4 协议面     | `mcp/*`、`oauth/*`、`portal/*`                                       | **按需**，从路由入口查                                             |
| L5 组合       | `server/http.ts`、`index.ts`                                         | **精读**，理解路由和依赖注入                                       |

### `persistence` 的四层

`src/persistence/query.ts` 是与业务无关的 SQL 执行器、CRUD builder 和 db-bound
`QueryBuilder`；`src/persistence/schema.ts` 只放 `TABLES`；`src/persistence/statements/`
按领域分 `users`、`sessions`、`agents`、`oauth`、`events`。`createStatements(db)` 把这些
定义绑到一个连接上，`src/persistence/store.ts` 只编排事务、锁顺序和传值。

表名和字段以 `src/persistence/types.ts` 与迁移为准；不要为了“读完”去背所有迁移。

### 关键不变量

完整清单见 [`invariants.md`](./invariants.md)。最短版本：

- **主密钥派生一切。** `NOVA_MASTER_KEY` 经 HKDF 派生令牌哈希密钥、IP 哈希密钥、Cookie
  签名密钥和 Ed25519 签名种子。
- **数据库只存哈希或密文。** OAuth token、Agent session、登录 state 只存 keyed HMAC；
  CASTGC 只存 AES-256-GCM 信封，AAD 绑定会话 ID。
- **CAS 请求全部 `redirect: 'manual'`。** CASTGC 和 ticket 都在 302 上。
- **刷新令牌严格轮换。** 旧 refresh token 原子吊销；重放旧值直接失败。
- **MCP 身份只从请求本身来。** 绝不从工具参数或 User-Agent 猜身份。

---

## 3. 三条请求路径

### A. `/mcp` + OAuth

1. Host 请求 `/mcp`，无 token → 401 挑战；
2. Host 发现 `/.well-known/oauth-protected-resource/mcp` 和授权服务器元数据；
3. `/register` 动态注册公开客户端，PKCE S256；
4. 浏览器 `/authorize` 完成南大登录并显式同意；
5. `/token` 换 access / refresh token；
6. 后续请求带 `Authorization: Bearer nova_oat_…`，Nova 校验哈希、用户和南大会话状态；
7. refresh 时原子轮换，`nju_logout` 吊销该用户全部 OAuth token。

入口：`src/oauth/app.ts` → `src/oauth/service.ts`；浏览器登录由 `SessionService` 通过
`core/contracts.ts` 的 `BrowserLogin` 注入。

### B. `/mcp?session=1` + Agent 会话

1. `initialize` 创建 `nova.agent_sessions` 行，返回 `Mcp-Session-Id`（原始值只出现一次）；
2. 未绑定用户时，`nju_login` 生成一次性 `nova_lgn_…` 链接；
3. 浏览器 `/agent-login?state=…` 完成 CAS 登录；
4. state 原子消费，Agent 会话绑定到用户；
5. Host 后续请求带 `Mcp-Session-Id`，Nova 找到用户。

入口：`src/mcp/http.ts`（身份裁决）→ `src/auth/sessionService.ts`；页面在
`src/portal/http.ts`。

### C. 门户 Cookie

`/login` 成功后设置签名的 `nova_portal` Cookie（HttpOnly、SameSite=Lax）。它只用于门户和
OAuth 授权页的浏览器身份，不是 `/mcp` 凭证。默认一年，可用
`NOVA_PORTAL_SESSION_SECONDS` 调整；它不会延长 CAS CASTGC 的寿命。

入口：`src/portal/http.ts`；页面在 `src/portal/pages.ts`。

---

## 4. 身份断言与受管 MCP

对下游真正可用的接口是 MCP 工具 `nova_identity_assertion`，不是某个内部 TypeScript 类型。
工具由 `src/mcp/tools.ts` 注册，调用 `SessionService.assertion()`，签发 Ed25519 JWT；下游
从 `/.well-known/nova-jwks.json` 取公钥验签。

受管 MCP 是独立服务，不能 import Nova 的 `src/`。因此它依赖的是工具输入 schema、JWT
claims 和 JWKS。要扩展这条链路，改 `SessionService.assertion()`、工具 schema 或断言
claims。

断言的身份只来自 `AuthContext`：Agent session 或 OAuth client，不含任何静态凭证字段。
签发前还会按 `audience` 查注册表、按 principal 查 active 安装；scope 只能取安装授权的
子集。断言里的 `agent_id` 是持久 Agent ID（`nova.agents.id`）或 `oauth:<client_id>`，
不是单次 transport session ID。

外部 MCP 的代理链路在 `src/mcp/proxy.ts`：`/mcp/<slug>` → OAuth/Agent 身份 →
`SessionService.authorizeManagedMcp` → 注入断言 → 上游。上游会话 ID 加密存放在
`nova.managed_mcp_sessions`，客户端只看网关会话。门户目录和安装页在
`src/portal/pages.ts` / `http.ts`。

---

## 5. 常用入口

| 想做什么             | 先看                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------- |
| 改工具 schema / 文案 | `src/mcp/tools.ts`、`src/mcp/context.ts`                                                 |
| 改 HTTP 身份裁决     | `src/mcp/http.ts` 的认证与 `/mcp` 分派                                                   |
| 改 OAuth             | `src/oauth/service.ts`、`oauth/app.ts`、`oauth/provider.ts`                              |
| 改门户页面           | `src/portal/pages.ts` 的导出签名，跳过 HTML 正文                                         |
| 改共享 HTML 外壳     | `src/portal/pages.ts` 的 `layout`；OAuth 只通过 `portal/api.ts` 使用                      |
| 查某条 SQL           | 先到 `src/persistence/statements/<领域>.ts` 找方法，再到 `store.ts` 看调用点              |
| 改 CAS 行为          | `src/auth/cas/client.ts`，再看 `auth/cas/{html,cookieJar}.ts`                            |
| 查保活               | `src/auth/scheduler.ts` + `sessionService.refreshSession` + `store.claimDueSession`      |
| 改 HTTP 路由/生命周期 | `src/server/http.ts`；业务处理放对应模块                                                 |
| 加数据库迁移         | 新建 `db/migrations/0NN_*.sql`，不要改已应用的迁移                                       |

### 迁移规则

`runMigrations()` 把每个文件的 SHA-256 存在 `nova.schema_migrations`。当前全新安装由
空库基线 `001_init.sql` 和受管 MCP 迁移 `002_managed_mcp.sql` 组成；任何已应用文件都
不要修改，否则启动会报 `Migration ... was modified after being applied`。删表/删列/删
数据只能追加新的 `0NN_*.sql`；旧库不能靠基线升级，只能重建。

---

## 6. 测试怎么读

```bash
npm test                 # 单元测试，不需要数据库
npm run test:integration # 需要 NOVA_TEST_DATABASE_URL 指向一次性 PostgreSQL
npm run test:all
```

| 文件                              | 覆盖                                                           |
| --------------------------------- | -------------------------------------------------------------- |
| `test/unit/core-config.test.ts`   | 配置默认值、必须项、HTTPS/Cookie/路径校验、密钥格式、DSN 脱敏  |
| `test/unit/core-crypto.test.ts`   | AES-GCM 封装、签名 Cookie、令牌/指纹/HMAC                      |
| `test/unit/core-errors.test.ts`   | `NovaError` → 公开错误的脱敏边界                              |
| `test/unit/portal-pages.test.ts`  | 门户 HTML 转义                                                  |
| `test/unit/migrations.test.ts`    | 已应用迁移的校验和快照；新增迁移必须同步更新                   |
| `test/integration/schema.test.ts` | 空白库由 `001_init.sql` 建成当前模型；无 `NOVA_TEST_DATABASE_URL` 时 skip |

单元测试只碰纯函数和内存对象；集成测试只连 `NOVA_TEST_DATABASE_URL`，并会执行迁移，
**不要指向生产库**。登录、并发会话、OAuth 轮换等端到端用例尚未随仓库提供，需要时在
`test/integration/` 下补，并复用 `package.json` 里的脚本。

---

## 7. 三个高频误读

1. **以为 `Mcp-Session-Id` 是 SDK 协议会话。** SDK 侧 `sessionIdGenerator: undefined`，
   这个头是 Nova 自己的 `agent_sessions` 行。
2. **以为门户 Cookie 能访问 `/mcp`。** 不能。`/mcp` 只认 OAuth access token 或
   `?session=1` 的 Agent 会话。
3. **以为 `nova_identity_assertion` 可以给任意 audience 签发。** 现在只接受已注册、且
   当前 Agent/OAuth 客户端已安装的 audience；scope 也必须是安装授权的子集。

---

## 8. 不要读 / 不要碰

| 路径                         | 说明                                                                |
| ---------------------------- | ------------------------------------------------------------------- |
| `dist/`                      | 构建产物，看 `src`                                                  |
| `.scratch/`                  | 本地一次性 PostgreSQL、抓包和实验数据，已 gitignore；不要提交或打包 |
| `.env`、`.env~`、`..env.un~` | 本地密钥和编辑器备份；不要读取、提交或粘贴                          |
| `ref/`                        | 参考材料，不是运行时代码                                            |

配置以 `.env.example` 和 `src/core/config.ts` 为准。公开部署必须 HTTPS；
`NOVA_MASTER_KEY` 必须独立备份，丢失后数据库里的 CASTGC 和所有令牌哈希都无法恢复。
