# Nova MCP

Nova 是基于南京大学统一身份认证的 MCP 网关。它把 CAS 登录、会话保活、OAuth 2.1、
Agent 会话、受管 MCP 代理和数据面封装成一个可部署服务，让第三方 MCP 在用户授权下
访问南大身份与数据，同时永远不接触密码、CASTGC 或门户 Cookie。

当前版本：`0.1.1`

## 快速开始

1. 准备 PostgreSQL 和一个至少 32 字节的 `NOVA_MASTER_KEY`。
2. 参考 `.env.example` 设置环境变量。Nova 不读取 `.env` 文件；请通过进程环境或
   `node --env-file=.env dist/index.js` 注入。
3. 安装依赖、迁移并启动：

```bash
npm install
npm run build
npm run db:migrate
npm start
```

如果部署环境只安装运行时依赖，先在有构建依赖的阶段执行 `npm run build`，之后可用
`node dist/index.js db:migrate` 和 `node dist/index.js mcp:register -- ...` 执行
管理命令。

Docker Compose 部署时，`app` 只发布到宿主机 `127.0.0.1:3000`，`db` 只在容器网络内
可达。首次部署生成 `.env` 并重建数据库：

```bash
./scripts/deploy-docker.sh --reset https://nova.example.edu
```

之后更新代码时不要带 `--reset`，避免清空数据库：

```bash
./scripts/deploy-docker.sh
```

管理员注册受管 MCP：

```bash
npm run mcp:register -- \
  --slug calendar \
  --name 校历 \
  --audience calendar \
  --url https://calendar.example.edu/mcp \
  --scopes nju-academic:read \
  --attributes '{"affiliation":["student","faculty"]}'
```

## 配置

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `NOVA_MASTER_KEY` | 是 | 根密钥；派生 token 哈希、Cookie 加密/签名、CASTGC 加密和 Ed25519 种子 |
| `NOVA_DATABASE_URL` | 是 | PostgreSQL 连接串 |
| `NOVA_PUBLIC_BASE_URL` | 否 | 对外 origin，默认 `http://localhost:3000` |
| `NOVA_LISTEN_HOST` / `NOVA_PORT` | 否 | 监听地址与端口 |
| `NOVA_CAS_BASE_URL` | 否 | 默认 `https://authserver.nju.edu.cn` |
| `NOVA_CAS_SERVICE_URL` | 否 | CAS service 参数，默认 `${NOVA_CAS_BASE_URL}/authserver/a`（CAS 自带已注册服务） |
| `NOVA_ASSERTION_ISSUER` | 否 | 断言 `iss`，默认 public base origin |
| `NOVA_ACADEMIC_BASE_URL` | 否 | `academic` adapter 的 ehallapp origin，例如 `https://ehallapp.nju.edu.cn` |
| `NOVA_ACADEMIC_ROLE_ID` | 否 | ehall 课表角色；默认值随南大课表应用版本变化时可覆盖 |
| `NOVA_ACADEMIC_WARNING_ROLE_ID` | 否 | 学业预警应用角色 |
| `NOVA_ACADEMIC_PROGRAM_ROLE_ID` | 否 | 培养方案应用角色 |
| `NOVA_WORKSTUDY_BASE_URL` | 否 | 勤工助学 origin；默认复用 `NOVA_ACADEMIC_BASE_URL` |
| `NOVA_COOKIE_SECURE` | 否 | 门户 Cookie 是否要求 HTTPS |

`NOVA_MASTER_KEY` 不可更换：换 key 会导致已有 CASTGC、token/session 哈希和断言
全部失效。

## 验证

```bash
npm run docs:check
npm run arch:check
npm run typecheck
npm test
npm run test:integration   # 需要 TEST_DATABASE_URL 指向一次性 PostgreSQL
```

## 文档

1. `AGENTS.md`：Agent 工作协议、目标模块和边界规则。
2. `docs/README.md`：文档索引、阅读路线和单一事实来源。
3. `docs/architecture.md`：模块、依赖矩阵和能力边界。
4. `docs/managed-mcp.md`：受管 MCP 的身份与代理契约。
5. `docs/mcp-catalog.md`：主 MCP 的可用 MCP 目录契约。
6. `docs/data-plane.md`：南大数据面契约。
7. `docs/data-adapters.md`：数据源 adapter 接入规范。
8. `docs/invariants.md`：安全底线。

## 许可证

本项目采用 [Apache License 2.0](./LICENSE)。除非贡献者明确另行说明，提交并意图
纳入本项目的贡献按 Apache-2.0 第 5 条授权。
