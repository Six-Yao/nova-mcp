# Nova MCP 维护指南（给 Agent）

本文件是进入仓库的默认工作协议。先读本文件，再只读自己负责的模块。
项目核心内容：通过南京大学统一认证接入 MCP，再基于此管理可用的子 MCP
即：基于校内统一身份认证的 MCP 服务构建，在服务器上搭建 MCP 服务集群，集群支持部署第三方开发的 MCP

## 1. 设计原则

模块化组装、编程，通过标准的接口文档通信
凡涉及不确定的、需要测试的、需要迁移兼容旧代码的，与开发者讨论，开发者会进行配合，禁止自己执行命令随意行动，防范过度兼容导致代码臃肿
云端更新后，将会通过共享终端进行操作，禁止在其余地方与云服务器通信

## 2. 开工前：只读自己负责的模块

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

先读目标模块的 `README.md` 和 `api.ts`，再按调用链读内部文件。跨模块只允许 import 对方的 `api.ts`。

## 3. 架构与安全文档

- `docs/architecture.md`：模块边界、依赖矩阵、持久化分层、契约注入。
- `docs/invariants.md`：密钥、会话、OAuth、数据库、HTTP 的不变量。
- `docs/code-reading-guide.md`：按请求生命周期阅读的路线。
- `docs/database-permissions.md`：数据库权限和用户隔离。
- `docs/managed-mcp.md`：受管 MCP 的下游契约。

## 4. 修改前

1. 确认改动属于哪个模块；如果一个改动跨三个以上模块，先重新设计边界，与开发者讨论。
2. 禁止读取、打印或提交 `.env`、master key、密码、CASTGC、原始 token。
3. `test/` 下的测试不再需要后即删除，保持仓库整洁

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
