# Contributing to Nova

感谢你愿意参与 Nova。Nova 处理统一身份认证、会话、OAuth 和校园数据，错误的改动
可能直接影响用户隐私和账号安全，因此这里采用“先确认契约，再写实现”的贡献方式。

本文件面向代码、文档、测试和接口贡献者。下游 MCP 只需接入现有能力时，不必修改
Nova，直接阅读 [`docs/managed-mcp.md`](./docs/managed-mcp.md)、
[`docs/mcp-catalog.md`](./docs/mcp-catalog.md) 和
[`docs/data-plane.md`](./docs/data-plane.md)。

## 可以贡献什么

| 类型 | 是否需要预先讨论 | 入口 |
| --- | --- | --- |
| 文档修正、示例补充、错别字 | 否 | 直接提交 PR |
| UI、可访问性、页面文案 | 建议先提 issue | [`docs/portal-ui.md`](./docs/portal-ui.md) |
| 测试、已有适配器健壮性 | 建议先提 issue | 对应模块和测试 |
| 新增下游 MCP 示例 | 否 | `examples/` 或文档 |
| 新增数据源或 resource | 是 | 本文件「新接口提案」 |
| 新 scope、断言 claims、token 生命周期 | 是 | 先提 issue，维护者确认后再写代码 |
| OAuth、会话、代理和数据库迁移 | 是 | 先提 issue，必要时先写设计文档 |
| 安全漏洞 | 是，且必须私下报告 | [`SECURITY.md`](./SECURITY.md) |

请不要用大型 PR 直接引入新架构、新数据源或新安全边界。维护者可能会要求拆分、补充
契约或先实现一个最小切片。

## 新接口提案

Nova 的数据面不是通用 HTTP 代理。一个 resource 进入 Nova 后，会获得统一的 token、
安装、scope、会话、缓存、审计和错误语义，因此新增接口前必须先把边界说清楚。

请先在 GitHub issue 中回答以下问题。没有 issue 也可以先提交一个只包含设计文档的
PR，但不要直接实现取数代码。

### 1. 目标与非目标

- 这个接口为哪个下游 MCP 或用户场景服务？
- 需要哪些字段？为什么现有 resource 不能满足？
- 明确不提供哪些写操作、批量查询或跨用户查询。

### 2. 上游归属与认证

- 上游系统名称、归属单位和负责人；只写公开可确认的信息。
- 固定 origin、固定端点和访问时段；Nova 不接受调用方传 URL 或 host。
- 上游使用 CAS、应用角色、门户会话还是其他机制？
- 是否需要新增环境变量？不要把真实凭据写进 issue。

### 3. 资源契约

- 建议的 `namespace/resource`，例如 `academic/grades`。
- 复用已有 scope 还是新增 scope；新增 scope 必须说明为什么不能复用。
- 参数名、类型、默认值、边界和是否可选。
- 脱敏后的 DTO 示例，以及 `schema` 名称和版本。
- 空数据、会话失效、上游不可达、上游业务错误和分页不完整时的语义。
- 是否需要缓存；缓存必须按用户隔离，并说明失效条件。

### 4. 数据最小化与安全

- 哪些字段必须返回，哪些字段明确丢弃？
- 身份是否只来自会话，是否误把学号、用户 ID 或任意路径作为参数？
- 是否会接触姓名、证件、联系方式、家庭信息等无关敏感字段？
- 如何避免 SSRF、跨用户命中、原始 payload 泄露和错误正文泄露？

### 5. 验证方式

- 准备覆盖哪些正常、空数据、未知参数和上游失败场景？
- 测试 fixture 如何合成，如何保证不包含真实用户数据？
- 是否需要人工实测？如果需要，说明使用什么测试账号和数据范围。

维护者确认 resource 名、scope、DTO、上游归属和错误语义后，先更新对应文档，再写
实现。文档是契约，不是实现完成后的说明。

## 本地开发

要求 Node.js 24 和 PostgreSQL 16。建议使用本机数据库或一次性容器，禁止连接生产
数据库。

```bash
npm ci

export NOVA_MASTER_KEY="$(openssl rand -base64 32)"
export NOVA_DATABASE_URL='postgres://nova:change-me@localhost:5432/nova'
export NOVA_PUBLIC_BASE_URL='http://localhost:3000'
export NOVA_COOKIE_SECURE=false

npm run db:migrate
npm run dev
```

本地 `NOVA_MASTER_KEY` 生成一次后固定保存，不要每次启动都重新生成。

Nova 不自动读取 `.env`。可以从 `.env.example` 复制字段到本地 shell、进程管理器或
`node --env-file`，但真实的 `.env` 不应提交。

真实南大账号仅用于你明确需要的人工验证。单元测试应使用 fake session、fake fetch
和合成数据，不要依赖真实 CASTGC、Cookie 或用户数据。

## 代码边界

开始编码前至少阅读：

1. [`AGENTS.md`](./AGENTS.md)：工作纪律、模块职责和边界规则。
2. [`docs/architecture.md`](./docs/architecture.md)：模块依赖和接口边界。
3. [`docs/invariants.md`](./docs/invariants.md)：不能破坏的安全底线。
4. 与改动相关的契约文档。

主要规则：

- 跨模块只能 import 对方的 `api.ts`，不要引用其他模块内部文件。
- `persistence` 是唯一出现 `pg` 和 SQL 的模块；新增表或查询同时新增迁移。
- 数据源逻辑放 `src/data/adapters/`，不要新建跨模块 `utils/` 桶。
- 新页面放 `portal`，新 MCP 工具放 `mcp`，新 HTTP 路由放 `server`。
- 身份只从凭据本身来，不能从工具参数、User-Agent 或 client name 推断。
- 不把 CASTGC、门户 Cookie、OAuth token、真实用户数据或上游原始 payload 写进日志、
  测试快照、文档或提交。
- 已应用的迁移不可修改；删表、删列或改变已有数据含义必须先得到维护者确认。

## 提交前门禁

```bash
npm run docs:check
npm run arch:check
npm run typecheck
npm test
npm run build
git diff --check
```

涉及数据库、并发、OAuth 或迁移时，使用一次性 PostgreSQL 运行：

```bash
TEST_DATABASE_URL='postgres://...' npm run test:integration
```

新增或修改数据 resource 后，先更新契约文档，再重新生成资源目录：

```bash
npm run docs:data
npm run docs:check
```

不要为了让测试通过而删除有意义的断言、跳过测试或把测试指向生产环境。无法验证的
改动需要在 PR 中明确说明。

## PR 约定

- 从 `main` 新建分支，建议使用 `feat/<topic>`、`fix/<topic>`、`docs/<topic>`、
  `test/<topic>` 或 `refactor/<topic>`。
- 提交信息使用英文，建议使用 `feat:`、`fix:`、`docs:`、`test:`、`refactor:`、
  `chore:` 前缀。
- 一个 PR 解决一个问题；不要混入无关格式化、重命名或顺手重构。
- PR 描述写清：改了什么、为什么改、如何验证、有哪些已知风险、文档是否同步。
- 契约、模块边界或安全行为变化必须附对应文档链接。
- 允许使用 AI 辅助开发，但提交者必须理解代码、验证行为，并对提交负责。
- 不要提交生成物、真实凭据、数据库导出或无法公开的用户数据。
- 外部贡献通过 PR 合入；部署和生产数据库操作由维护者负责。

评审者可能要求缩小范围、补测试、补文档或先拆分契约。涉及安全边界的改动，即使代码
很小，也可能需要额外评审。

## 协作方式

- 对事不对人，优先讨论行为、边界和可验证证据。
- 不确定时先提问，不要用未经验证的假设扩大改动。
- 发现与本次改动无关的问题时，单独提 issue，不要顺手修进当前 PR。
- 不在公开 issue、PR 或截图中粘贴密码、master key、CASTGC、Cookie、token、数据库
  连接串或真实用户数据。

## 许可证

Nova 使用 [Apache License 2.0](./LICENSE)。除非你明确另行说明，你提交并意图纳入
本项目的贡献按 Apache-2.0 第 5 条授权。请不要提交你无权按该许可证授权的代码、
文档、图片或其他素材。
