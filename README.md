# Nova MCP

Nova 是南京大学统一身份认证的 MCP 网关。它把 CAS 登录、会话保活、OAuth 2.1、
Agent 会话、受管 MCP 代理和数据面封装成一个可部署服务，让第三方 MCP 在用户授权下
访问南大身份与数据，同时始终接触不到密码、CASTGC 或门户 Cookie。

当前版本：`0.1.1`。项目仍处于早期阶段，数据资源和开发者接口会继续扩展。

## 能力与边界

Nova 提供五个面：

| 面 | 能力 |
| --- | --- |
| 身份面 | CAS 登录、南大会话保活、OAuth 2.1、短期身份断言 |
| 受管 MCP 面 | MCP 注册、用户安装、按 principal 隔离、`/mcp/<slug>` 代理 |
| 数据面 | 使用用户 active 会话按需取数，返回稳定、带版本的 DTO |
| 高风险浏览器面 | 唯一 Browser MCP 在用户确认风险后，通过独立 Chromium 服务执行受限页面动作 |
| 控制面 | 浏览器登录、授权、控制台、应用详情和开发者文档 |

Nova 有意不提供：

- 任意 URL 或任意上游请求代理；
- 向下游转发 CASTGC、门户 Cookie 或 Nova access token；
- 在身份断言中携带课表、成绩等业务数据；
- 由核心维护一套覆盖所有上游系统的全局数据模型。

浏览器面只允许配置过的南大 origin，不向 MCP 暴露 CASTGC、Cookie、任意脚本或
CDP。启用方式、动作语义和风险边界见 [`docs/browser-access.md`](./docs/browser-access.md)。

如果你要接入已有能力，应优先复用现有 MCP 目录和数据面。新增数据源需要先走接口
提案，见 [`CONTRIBUTING.md`](./CONTRIBUTING.md#新接口提案)。

## 快速开始

### 本地开发

需要 Node.js 24 和 PostgreSQL 16。Nova 不会自动读取 `.env`，请通过 shell 或进程
环境注入配置；`.env.example` 和 `.env.docker.example` 只作为字段示例。

```bash
npm ci

export NOVA_MASTER_KEY="$(openssl rand -base64 32)"
export NOVA_DATABASE_URL='postgres://nova:change-me@localhost:5432/nova'
export NOVA_PUBLIC_BASE_URL='http://localhost:3000'
export NOVA_COOKIE_SECURE=false

npm run db:migrate
npm run dev
```

本地 `NOVA_MASTER_KEY` 生成一次后固定保存；每次重启都重新生成会让已有会话和 token
失效。

本地开发不要连接生产数据库，也不要把真实的 CASTGC、门户 Cookie、OAuth token 或
用户数据写入测试和日志。

### Docker 部署

Docker Compose 部署时，`app` 只发布到宿主机 `127.0.0.1:3000`，`db` 只在容器网络内
可达。首次部署会生成 `.env` 并重建数据库：

```bash
./scripts/deploy-docker.sh --reset https://nova.example.edu
```

`--reset` 会清空数据库。之后更新代码时不要带该参数：

```bash
./scripts/deploy-docker.sh
```

浏览器能力默认关闭。启用时在 `.env` 设置 `NOVA_BROWSER_ENABLED=true`、专用
Browser MCP 和允许 origin；`scripts/deploy-docker.sh` 会自动带上 `browser`
profile。也可以手动启动：

```bash
docker compose --profile browser up -d --build
```

### 注册受管 MCP

```bash
npm run mcp:register -- \
  --slug calendar \
  --name 校历 \
  --audience calendar \
  --url https://calendar.example.edu/mcp \
  --scopes nju-academic:read \
  --attributes '{"affiliation":["student","faculty"]}'
```

## 接入与开发

| 目标 | 从这里开始 |
| --- | --- |
| 接入已有受管 MCP | [`docs/managed-mcp.md`](./docs/managed-mcp.md) |
| 注册或发现可用 MCP | [`docs/mcp-catalog.md`](./docs/mcp-catalog.md) |
| 调用已发布的数据资源 | [`docs/data-plane.md`](./docs/data-plane.md) |
| 新增数据源或 resource | [`CONTRIBUTING.md`](./CONTRIBUTING.md#新接口提案) |
| 修改门户或 UI | [`docs/portal-ui.md`](./docs/portal-ui.md) |
| 理解模块边界 | [`docs/architecture.md`](./docs/architecture.md) |

新接口、新 scope、断言 claims、token 生命周期、OAuth 行为或数据库迁移都属于高影响
改动，先提 issue 并确认契约，再写实现。

## 参与贡献

外部贡献请先阅读 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。适合起步的方向包括文档、
测试、示例 MCP、门户交互和已有适配器的健壮性；新增数据接口需要先说明上游归属、
认证方式、数据最小化、错误语义和验证方式。

提交前至少运行：

```bash
npm run docs:check
npm run arch:check
npm run typecheck
npm test
npm run build
git diff --check
```

涉及数据库、并发或 OAuth 时，额外用一次性 PostgreSQL 运行：

```bash
TEST_DATABASE_URL='postgres://...' npm run test:integration
```

## 配置

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `NOVA_MASTER_KEY` | 是 | 根密钥；派生 token 哈希、Cookie 加密/签名、CASTGC 加密和 Ed25519 种子 |
| `NOVA_DATABASE_URL` | 是 | PostgreSQL 连接串 |
| `NOVA_PUBLIC_BASE_URL` | 否 | 对外 origin，默认 `http://localhost:3000` |
| `NOVA_LISTEN_HOST` / `NOVA_PORT` | 否 | 监听地址与端口 |
| `NOVA_CAS_BASE_URL` | 否 | 默认 `https://authserver.nju.edu.cn` |
| `NOVA_CAS_SERVICE_URL` | 否 | CAS service 参数，默认 `${NOVA_CAS_BASE_URL}/authserver/a` |
| `NOVA_ASSERTION_ISSUER` | 否 | 断言 `iss`，默认 public base origin |
| `NOVA_ACADEMIC_BASE_URL` | 否 | `academic` adapter 的 ehallapp origin |
| `NOVA_ACADEMIC_ROLE_ID` | 否 | ehall 课表应用角色 |
| `NOVA_ACADEMIC_WARNING_ROLE_ID` | 否 | 学业预警应用角色 |
| `NOVA_ACADEMIC_PROGRAM_ROLE_ID` | 否 | 培养方案应用角色 |
| `NOVA_WORKSTUDY_BASE_URL` | 否 | 勤工助学 origin；默认复用 `NOVA_ACADEMIC_BASE_URL` |
| `NOVA_BROWSER_ENABLED` | 否 | 是否启用高风险浏览器能力，默认 `false` |
| `NOVA_BROWSER_SERVICE_URL` | 启用时 | 私有 browser-service 地址，例如 `http://browser:3000` |
| `NOVA_BROWSER_SERVICE_TOKEN` | 启用时 | Nova 到 browser-service 的内部服务令牌，至少 32 字符 |
| `NOVA_BROWSER_MCP_SLUG` | 启用时 | 唯一获准使用浏览器能力的 MCP slug |
| `NOVA_BROWSER_ALLOWED_ORIGINS` | 启用时 | 逗号分隔的允许 origin |
| `NOVA_BROWSER_TOKEN_TTL_SECONDS` | 否 | browser token 有效期，默认 90 秒 |
| `NOVA_BROWSER_SESSION_TTL_SECONDS` | 否 | 浏览器会话最大寿命，默认 900 秒 |
| `NOVA_BROWSER_IDLE_TTL_SECONDS` | 否 | 浏览器会话空闲回收时间，默认 180 秒 |
| `NOVA_COOKIE_SECURE` | 否 | 门户 Cookie 是否要求 HTTPS |

`NOVA_MASTER_KEY` 不可更换：换 key 会导致已有 CASTGC、token/session 哈希和断言
全部失效。

## 文档

| 文档 | 用途 |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | Agent 工作协议、目标模块和边界规则 |
| [`docs/README.md`](./docs/README.md) | 文档索引、阅读路线和单一事实来源 |
| [`docs/architecture.md`](./docs/architecture.md) | 模块、依赖矩阵和能力边界 |
| [`docs/managed-mcp.md`](./docs/managed-mcp.md) | 受管 MCP 身份与代理契约 |
| [`docs/mcp-catalog.md`](./docs/mcp-catalog.md) | 主 MCP 的目录、安装和工具调用契约 |
| [`docs/data-plane.md`](./docs/data-plane.md) | 数据面资源、参数、DTO 和错误语义 |
| [`docs/data-adapters.md`](./docs/data-adapters.md) | 数据源 adapter 的接入规范 |
| [`docs/browser-access.md`](./docs/browser-access.md) | 唯一 Browser MCP 的 headless 交互契约 |
| [`docs/invariants.md`](./docs/invariants.md) | 密钥、会话、OAuth 和数据安全底线 |
| [`SECURITY.md`](./SECURITY.md) | 漏洞和敏感信息的私下报告方式 |

## 许可证

本项目采用 [Apache License 2.0](./LICENSE)。除非贡献者明确另行说明，提交并意图
纳入本项目的贡献按 Apache-2.0 第 5 条授权。
