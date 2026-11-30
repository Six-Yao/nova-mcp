# Nova MCP 维护指南（给 Agent）

Nova 是南京大学统一身份认证的 MCP 网关：把 CAS 登录、会话保活、OAuth 2.1、Agent
会话和受管 MCP 代理封装成一个可部署服务，并为第三方 MCP 提供受控的南大身份与数据
访问面。

本文件是进入仓库的默认工作协议。先读本文件，再读 `docs/README.md` 和目标模块的
`README.md` / `api.ts`；不要顺序通读 `src/`。

## 1. 工作纪律

- 讨论与文档使用简体中文；代码、类型标识符、配置键和 Git 提交信息使用英文。
- 向用户解释架构时，优先使用职责、边界和数据流，非必要不堆代码名词。
- 新模块、跨模块边界调整或协议契约变化，必须先写或更新设计文档并得到用户确认；
  文档未确认前不写实现代码。
- 不为未发生的兼容性写分支。需要兼容旧行为、需要实测或需要迁移时，先与开发者讨论；
  不确定就停下来问，禁止自行扩大改动。
- 注释只解释代码无法表达的“为什么”（安全、协议、兼容性），不复述代码；能用类型、
  命名和结构表达的，不写注释。
- 不使用全局单例；依赖显式传参、可实例化；只有组合根 `src/index.ts` 负责装配。
- 只有用户明确要求时才执行 `git commit` / `git push`。
- 未经用户明确允许，不修改本文件。
- 禁止读取、打印或提交 `.env`、master key、数据库密码、CASTGC、原始 token。
- 云端更新只通过共享终端进行；不要在其他地方连接云服务器，也不要在共享终端自行
  尝试连接，需开发者同意。
- 不再需要的测试及时删除；不要留下“以后可能有用”的测试或脚本。

## 2. 机械门禁

提交前至少运行：

```bash
npm run arch:check      # 跨模块 import、pg 归属、模块环
npm run typecheck
npm test                # 单元测试，不需要数据库
git diff --check
```

涉及数据库、并发、OAuth 或迁移时再运行：

```bash
npm run test:integration   # 需要 NOVA_TEST_DATABASE_URL 指向一次性 PostgreSQL
```

`npm run test:all` 等价于单元 + 集成。新增迁移后必须同步更新
`test/unit/migrations.test.ts` 的校验和快照。禁止把集成测试指向生产库。

## 3. 先读什么

1. 本文件。
2. `docs/README.md`：文档地图和当前/目标状态。
3. `docs/architecture.md`：模块边界、依赖矩阵、请求生命周期。
4. 目标模块的 `src/<module>/README.md` 和 `src/<module>/api.ts`。
5. 涉及安全边界时读 `docs/invariants.md`。
6. 受管 MCP 读 `docs/managed-mcp.md`；数据面读 `docs/data-plane.md`。

## 4. 模块与依赖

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

`data` 是重构目标模块，当前尚未创建。创建时必须同步更新
`scripts/check-architecture.mjs` 的模块清单和依赖矩阵，否则 `arch:check` 会拒绝未注册目录。

## 5. 边界规则

- 跨模块只能 import 对方的 `api.ts`；模块内部文件不是公共接口。
- `core` 不依赖任何业务模块；公共类型优先放 `core/domain.ts`，跨模块窄接口放
  `core/contracts.ts`。
- `persistence` 是唯一出现 `pg` 和 SQL 的模块；只通过 `api.ts` 暴露 `Store`、连接/
  迁移函数和聚合端口；语句工厂和 `QueryBuilder` 是内部实现。
- `auth` 不 import `oauth`；需要 OAuth 管理能力时用 `OAuthGrantAdmin`，由组合根注入。
- `oauth` 不 import `auth`；需要会话判断时用 `SessionLookup`，由组合根注入。
- `mcp` / `portal` 不直接访问数据库；身份与受管 MCP 走 `SessionService`，OAuth
  token 校验走 `OAuthService`，不碰 SQL。
- `data` 不直接访问 CAS 内部；需要用户会话时用 `NjuSessionAccess` 窄契约，由组合根
  注入。数据适配器不能接受任意 URL，也不能把原始 CASTGC、门户 Cookie 或上游原始
  payload 透给下游。
- `server` 只做路由、装配和生命周期，不写业务规则。
- 新页面放 `portal`，新 MCP 工具放 `mcp`，新 HTTP 路由放 `server`，新表/查询放
  `persistence` + 新迁移，新数据源适配器放 `data/adapters/`。

## 6. 改动流程

1. 确认改动属于哪个模块；如果一个改动跨三个以上模块，先重新设计边界。
2. 读目标模块的 `README.md`、`api.ts` 和调用链，不靠搜索片段猜行为。
3. 架构或契约变化先写文档，明确“现状 / 目标 / 否决方案”，等用户确认。
4. 先补测试或至少写清验证方式，再做最小实现。
5. 跑门禁；涉及数据库/并发/OAuth 时跑集成测试。
6. 行为、契约或边界变化后同步更新 `docs/` 和模块 README。
7. 在最终回复里说明已验证什么、未验证什么、有哪些已知风险。

## 7. 安全底线

- 身份只从凭据本身来：OAuth bearer 或 `Mcp-Session-Id`；绝不从工具参数、User-Agent
  或 client name 推断。
- 受管 MCP 上游只收到短期断言和协议头；客户端 `Authorization`、Cookie、
  `Mcp-Session-Id` 必须剥离。
- 数据面只接受已注册适配器的 namespace 和受控参数；每次请求复检 active 南大会话、
  安装状态和 scope；缓存只能按用户隔离。
- 数据库只存哈希或密文；CASTGC、OAuth token、Agent session、登录 state 不得明文落库。
- HTML 输出必须经过 `escapeHtml`；CSP、`nosniff`、`DENY` 等安全头由 `core/http.ts`
  统一设置。
- 迁移只能追加，不能修改已应用文件；删表/删列/删数据必须先备份并得到明确确认。
- 日志、错误、文档和测试快照不得包含密码、CASTGC、原始 token、`.env` 内容。

## 8. 什么时候必须停下来问

- 改动跨三个以上模块，或需要新增模块。
- 新增外部数据源/适配器，但认证方式、错误语义或数据归属不清楚。
- 需要删除/重命名表、列、迁移，或改变已有数据含义。
- 改变 OAuth scope、断言 claims、token 生命周期、撤销语义。
- 需要访问云服务器、共享终端或生产数据库。
- 需要兼容旧客户端/旧数据，但不确定兼容范围。

## 9. 完成定义

- `arch:check`、`typecheck`、`test`（必要时 `test:integration`）通过。
- 新增/修改的行为有测试或明确的验证记录。
- 文档已更新，且没有把“目标”写成“现状”。
- 没有无关改动、没有遗留测试、没有秘密信息。
- 跨模块或契约变化已经过用户确认。

## 10. 文档规则

- 文档写作规范见 `docs/AGENTS.md`。
- 文档索引和当前/目标状态见 `docs/README.md`。
- `docs/architecture.md` 是模块边界的权威说明；安全底线以 `docs/invariants.md` 为准；
  下游契约以 `docs/managed-mcp.md` 和 `docs/data-plane.md` 为准。
- 每条规则只在一处定义，其他文档用相对链接引用，不复制。
