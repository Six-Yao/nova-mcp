# Nova MCP 维护指南（给 Agent）

本文件是进入仓库的默认工作协议。先读本文件，再只读自己负责的模块。

## 1. 只读自己负责的模块

| 模块          | 目录               | 公开入口              | 负责内容                                             |
| ------------- | ------------------ | --------------------- | ---------------------------------------------------- |
| core          | `src/core/`        | `src/core/api.ts`     | 领域类型、配置、错误、日志、令牌、HTTP、密码学       |
| persistence   | `src/persistence/` | `src/persistence/api.ts` | PostgreSQL、SQL、迁移、事务、端口                  |
| auth          | `src/auth/`        | `src/auth/api.ts`     | CAS、NJU 会话、Agent 会话、保活                      |
| oauth         | `src/oauth/`       | `src/oauth/api.ts`    | OAuth 2.1、DCR、PKCE、code/token、refresh 轮换       |
| portal        | `src/portal/`      | `src/portal/api.ts`   | 浏览器登录、dashboard、Agent 登录页、HTML 外壳       |
| mcp           | `src/mcp/`         | `src/mcp/api.ts`      | MCP 工具、身份裁决、Streamable HTTP                  |
| server        | `src/server/`      | `src/server/api.ts`   | HTTP 监听、路由、生命周期                            |
| composition   | `src/index.ts`     | —                     | 只做装配和进程生命周期                               |

不要为了“了解上下文”通读全部 `src/`。先读目标模块的 `README.md` 和 `api.ts`，再按调用链
读内部文件。跨模块只允许 import 对方的 `api.ts`。

## 2. 架构与安全文档

- `docs/architecture.md`：模块边界、依赖矩阵、持久化分层、契约注入。
- `docs/invariants.md`：密钥、会话、OAuth、数据库、HTTP 的不变量。
- `docs/code-reading-guide.md`：按请求生命周期阅读的路线。
- `docs/database-permissions.md`：数据库权限和用户隔离。
- `docs/managed-mcp.md`：受管 MCP 的下游契约。

## 3. 修改前

1. 确认改动属于哪个模块；如果一个改动跨三个以上模块，先重新设计边界，而不是到处加 import。
2. 不要在 `persistence` 之外写 SQL、import `pg`，也不要调用 `query.ts`/`statements/*`。
3. `db/migrations/001_init.sql` 是唯一的空库基线，没有历史升级链。不要修改已经应用过的
   基线；`nova.schema_migrations` 会校验 SHA-256。需要改表时追加 `002_*.sql`，同步更新
   `test/unit/migrations.test.ts` 的校验和，并读 `db/migrations/README.md`。旧库必须重建，
   不能靠基线“升级”。
4. 不要读取、打印或提交 `.env`、master key、密码、CASTGC、原始 token。
5. 保留 `ref/`、`NJU Always Login.txt` 和 `test/` 下的测试；删除或跳过测试需要用户明确确认。

## 4. 修改后必须执行

```bash
npm run arch:check
npm run typecheck   # src + test
npm test            # 单元测试，不需要数据库
```

涉及数据库、并发、OAuth 或退出逻辑时，再跑：

```bash
npm run test:integration   # NOVA_TEST_DATABASE_URL 指向一次性 PostgreSQL
```

空库能否由 `001_init.sql` 建成，只有跑过集成测试才能回答；没有数据库时它会明确 skip，
不要把它当成通过。

构建：

```bash
npm run build
```

不要在未验证的情况下声称测试通过。行数不是目标；边界清晰、行为不变才是。

## 5. 模块规则速查

- `core` 不依赖任何业务模块；公共类型优先放 `core/domain.ts`，跨模块窄接口放
  `core/contracts.ts`。
- `persistence` 只通过 `api.ts` 暴露 `Store`、连接/迁移函数和聚合端口；语句工厂和
  `QueryBuilder` 是内部实现。
- `auth` 不 import `oauth`；需要 OAuth 管理能力时用 `OAuthGrantAdmin`，由组合根注入。
- `oauth` 不 import `auth`；需要会话判断时用 `SessionLookup`，由组合根注入。
- `mcp`/`portal` 不直接访问数据库；只调用 `SessionService`。
- `server` 只做路由和生命周期，不写业务规则。
- 新页面放 `portal`，新 MCP 工具放 `mcp`，新 HTTP 路由放 `server`，新表/查询放
  `persistence` + 新迁移。

## 6. 运行时注意

- 默认端口 `3927`；门户 `http://localhost:3927`，MCP `http://localhost:3927/mcp`。
- `NOVA_MASTER_KEY` 不可替换；换 key 会让 CASTGC、token 哈希和签名全部失效。
- 同一用户只允许一个活跃 NJU 会话；Agent state 和 OAuth code 都是一次性。
- 不要启动替代服务或改端口来“绕过”现有实例；需要重启时先确认当前进程和构建版本。
