# Nova 架构：模块、边界与装配

本文是代码结构的权威说明。目标是让维护者只读自己负责的模块和它的 `api.ts`，不需要先读
完整个 `src/`。

## 1. 七个模块

```text
src/
├── core/         共享内核：领域词汇、配置、错误、日志、令牌、HTTP 原语、密码学
├── persistence/  PostgreSQL：连接、迁移、查询构造、语句目录、事务编排
├── auth/         南京大学 CAS 登录、NJU 会话、Agent 会话、保活
├── oauth/        OAuth 2.1 授权服务器：DCR、PKCE、code、token、refresh 轮换
├── portal/       浏览器控制台：登录、dashboard、Agent 登录页、HTML 外壳
├── mcp/          MCP 工具与 Streamable HTTP 传输
├── server/       HTTP 监听器、路由、生命周期
└── index.ts      组合根：只做装配和进程生命周期
```

共享平台能力拆成两层：`core` 是零业务依赖的内核（配置、错误、HTTP/密码学原语），
`server` 是 HTTP 适配与生命周期；业务模块永远不 import `server`。这样“平台”不会变成一个
被所有人依赖、又反过来依赖所有人的万能模块。

每个模块只有一个公开入口 `api.ts`。模块之间**只能**通过对方的 `api.ts` 引用，不能直接
import 对方的 `store.ts`、`query.ts`、`pages.ts`、`tools.ts` 等内部文件。

## 2. 依赖矩阵

| 模块          | 允许依赖                               | 职责                                               |
| ------------- | -------------------------------------- | -------------------------------------------------- |
| `core`        | 无                                     | 不依赖任何业务模块                                 |
| `persistence` | `core`                                 | 只在这里出现 `pg` 和 SQL                           |
| `auth`        | `core`, `persistence`                  | 管理 NJU 会话和 Agent 会话                         |
| `oauth`       | `core`, `persistence`, `portal`        | 只复用 portal 的 HTML 外壳、错误页和限流器         |
| `portal`      | `core`, `auth`                         | 浏览器会话和页面                                   |
| `mcp`         | `core`, `auth`, `oauth`                | 身份裁决、工具注册、MCP 传输                       |
| `server`      | `core`, `auth`, `oauth`, `portal`, `mcp` | 只做 HTTP 路由和生命周期，不含业务规则             |

`index.ts` 是唯一允许同时引用多个模块 `api.ts` 的装配点。

### 自动检查

```bash
npm run arch:check
```

`scripts/check-architecture.mjs` 会检查：

1. 跨模块 import 必须落在 `<module>/api.js`；
2. 依赖必须在上述矩阵内；
3. `pg` 只能出现在 `persistence`；
4. 模块图不能有环。

改完结构先跑它，再跑 `npm run typecheck`。

## 3. 公开接口不是“把所有东西 export 出去”

`api.ts` 只暴露**其他模块真正需要的粗粒度能力**：

- `auth/api.ts`：`SessionService`、`createSessionService`、`KeepaliveScheduler`、
  `createSessionLookup`、`StatusReport`，以及受管 MCP 的公开视图类型。CAS 客户端、secret
  box、signer、视图转换器都是内部实现。
- `persistence/api.ts`：`Store`、连接/迁移函数、聚合端口（`UserStore`、`SessionStore`、
  `AgentStore`、`EventStore`、`OAuthStore`）和窄读模型（`UserRecord`、`SessionRecord`、
  `OAuthTokenRecord` 等）。SQL 行类型、命令输入和 `QueryBuilder` 留在模块内部。
- `oauth/api.ts`：`OAuthService`、`NovaOAuthProvider`、`createOAuthApp`、`isOAuthPath`。
  OAuth 路由表由 `oauth/paths.ts` 拥有，server 不再重复路径字面量。
- `portal/api.ts`：`handlePortal`、共享 HTML 外壳（`layout`/`escapeHtml`）、错误页、
  限流器。
- `mcp/api.ts`：`handleMcp`、`McpRequestContext`、`handleManagedMcpProxy`、
  `ManagedProxyContext`。`createMcpServer`、`ToolContext` 和 `TOOL_COUNT` 是模块内实现，
  测试直接引用内部文件。
- `server/api.ts`：`startHttpServer` 及句柄类型。

新增跨模块能力时，先问：**调用方真的需要这个动词吗？** 不要把内部 repository、SQL
builder 或页面片段升级成公共 API。

## 4. 契约注入：打断 auth ↔ oauth 环

`auth` 需要统计/吊销 OAuth grant，`oauth` 需要判断用户是否还有活跃 NJU 会话。如果互相
import 就会形成环。`core/contracts.ts` 定义两个窄接口：

```text
SessionLookup     oauth  -> auth 的只读问题：hasActiveSession(userId)
OAuthGrantAdmin   auth   -> oauth 的管理动作：countGrants / revokeForUser
```

组合根构造具体实现并注入：

```text
createSessionLookup(store)  ──► OAuthService
OAuthService                ──► createSessionService({ oauth })
```

`auth` 和 `oauth` 在源码层面互不认识，只在 `index.ts` 相遇。

## 5. 持久化的分层

不要把 `persistence` 理解成“一堆 repository”。它内部有明确的四层：

```text
pool.ts / migrate.ts        连接与 schema 生命周期
        │
query.ts                    与业务无关的 SQL 执行器、CRUD builder、QueryBuilder
        │
schema.ts + statements/*    TABLES 和按领域分组的语句工厂
        │
store.ts                    事务、锁顺序、跨语句编排；实现 api.ts 的端口
```

- `statements/{users,people,sessions,agents,oauth,managedMcp,events}.ts` 是 SQL 的唯一归属地。
- `store.ts` 不拼 SQL，只选择语句、控制事务和传参。
- 应用模块拿到的是 `AuthStore` / `OAuthStore` 这类聚合端口，不是通用
  `select(table, where)`。持久化实现可以换，但端口动词不变。
- 现有 `001_init.sql` 是空库基线；上线后只追加新迁移，不改已应用文件；校验和由
  `nova.schema_migrations` 强制。

## 6. HTTP 组合

`server/http.ts` 是唯一创建 `node:http` 监听器的地方：

```text
/healthz                 健康检查
/.well-known/nova-jwks.json
/authorize /token ...    -> oauthApp（Express 子应用）
/mcp                     -> mcp/api.handleMcp
/mcp/<slug>              -> mcp/api.handleManagedMcpProxy
/、/docs、/apps/<slug>   -> portal/api.handlePortal
其他                     -> portal/api.handlePortal
```

- `mcp/http.ts` 只处理 MCP 身份和 transport，不再包含门户路由。
- `portal/http.ts` 只处理浏览器页面和表单。
- `server/http.ts` 负责 CORS/安全头、OAuth 子应用、Cookie codec、限流器和关闭流程。
- `core/http.ts` 提供共享的 body 读取、Cookie、JSON/HTML 响应和客户端 IP。

## 7. 请求身份路径

只有三条，不能互相冒充：

1. **OAuth**：`Authorization: Bearer nova_oat_…` → `OAuthService.authenticate` → `AuthContext`。
2. **Agent 会话**：`/mcp?session=1` 的 `Mcp-Session-Id` → `SessionService.resolveAgentSession`
   → 绑定的用户。
3. **门户 Cookie**：`nova_portal` 只用于 portal 和 OAuth 授权页，不是 `/mcp` 凭证。
4. **受管 MCP 代理**：`/mcp/<slug>` 接受 OAuth 或已绑定的 Agent 会话，然后必须通过
   `SessionService.authorizeManagedMcp` 的 principal 安装检查；门户 Cookie 不能代替。

人类身份永远来自凭据本身，绝不从工具参数、User-Agent 或 client name 推断。Agent 的
持久 principal 名称来自客户端在初始化时上报的 `clientInfo.name`，它只是应用标签，不是
身份凭据，也不能用来占用其他用户的 Agent。

## 8. 新增功能放在哪

| 需求                         | 位置                                                        |
| ---------------------------- | ----------------------------------------------------------- |
| 新 MCP 工具                  | `mcp/tools.ts`，身份只从 `ToolContext.auth` 取               |
| 新登录/校验规则              | `auth/sessionService.ts` 或 `auth/cas/*`                     |
| 新 OAuth grant/scope 规则    | `oauth/service.ts`                                          |
| 新页面                       | `portal/pages.ts` + `portal/http.ts`                        |
| 新表/新查询                  | 新迁移 + `persistence/statements/<域>.ts` + `store.ts` + 端口 |
| 新 HTTP 路由                 | `server/http.ts`；业务处理放对应模块                        |
| 受管 MCP 注册/安装/断言      | `auth/sessionService.ts` + `persistence/statements/managedMcp.ts` |
| 下游 MCP 代理                | `mcp/proxy.ts`；只调用 `SessionService`                     |
| 新跨模块只读能力             | `core/contracts.ts` 加窄接口，组合根注入                    |

## 9. 已知边界与后续演进

- `auth` / `oauth` 只接收 `persistence` 的窄读模型（`SessionRecord`、`UserRecord`、
  `OAuthTokenRecord` 等）。写命令类型仍由 persistence 拥有，调用方用结构化对象传入，但不在
  自己的模块里命名或再导出 SQL 行形状。这样端口签名变化时，耦合面只落在真正使用的字段上。
- `oauth` 复用 `portal` 的 HTML 外壳和限流器。这是有意的单向依赖；portal 的公开 API
  只暴露 `layout`、`escapeHtml`、`errorPage` 和 `SlidingWindowRateLimiter`。
- 限流器是进程内内存实现；多副本部署需要在反向代理或共享存储层补限流。
- 受管 MCP 的上游 URL 只存在于服务端注册表；代理没有通用 SSRF 防护，管理员必须只注册
  可信的 http(s) 地址，且生产环境应阻止访问内网/元数据地址。
- OAuth 资源元数据仍是单个 `/mcp` 资源；`/mcp/<slug>` 的隔离依赖代理层的安装检查，而
  不是每个 slug 一套 OAuth 资源。
- `SessionService`（约 650 行）仍是 auth 的核心类。拆分时应按“Agent 会话 / 账号会话 /
  CAS 刷新”切，而不是按文件行数机械切。
