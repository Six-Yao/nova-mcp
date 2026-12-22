# Nova 文档索引

`main` 分支保存当前实现、规范与契约。上一版完整实现和旧文档在 `archive` 分支，
只作为参考，不自动成为当前实现的约束。

## 1. 状态图例

| 状态 | 含义 |
| --- | --- |
| `target` | 已确认的目标，尚未实现 |
| `contract` | 对外接口或安全契约 |
| `current` | 已落地并通过当前分支的门禁与测试 |
| `—` | 规范或索引文档，不参与实现状态 |

## 2. 阅读路线

| 角色 | 顺序 |
| --- | --- |
| 外部贡献者 | `../CONTRIBUTING.md` → `AGENTS.md` → `docs/AGENTS.md` → `architecture.md` → `invariants.md` |
| 新 Agent / 维护者 | `AGENTS.md` → `docs/AGENTS.md` → `architecture.md` → `invariants.md` |
| 身份/受管 MCP | `managed-mcp.md` → `mcp-catalog.md` → `oauth-grants.md` → `invariants.md` → `architecture.md` |
| 浏览器能力 | `browser-access.md` → `managed-mcp.md` → `invariants.md` → `architecture.md` |
| 文件交付 | `file-delivery.md` → `managed-mcp.md` → `invariants.md` → `architecture.md` |
| 数据面 | `data-plane.md` → `data-adapters.md` → `architecture.md` → `invariants.md` |
| 数据查询扩展 | `data-plane.md` → `data-query-expansion.md` → `data-adapters.md` → `invariants.md` |
| 下游 MCP 接入 | `managed-mcp.md` → `mcp-catalog.md` → `oauth-grants.md` → `data-plane.md` |
| 门户 UI | `portal-ui.md` → `architecture.md` → `invariants.md` |
| 安全评审 | `invariants.md` → `managed-mcp.md` → `data-plane.md` |

## 3. 文档地图

| 文件 | 状态 | 用途 |
| --- | --- | --- |
| `AGENTS.md`（仓库根） | — | Agent 工作协议、目标模块、边界规则 |
| `docs/AGENTS.md` | — | 文档写作规范 |
| `docs/architecture.md` | current | 模块、依赖矩阵、能力边界 |
| `docs/managed-mcp.md` | current | 受管 MCP 身份与代理契约 |
| `docs/browser-access.md` | current | 浏览器提供者契约、自动登录握手与 CAS 交接 |
| `docs/file-delivery.md` | current | Box 自动开通、文件交付控制面与清理契约 |
| `docs/mcp-catalog.md` | current | 主 MCP 的 MCP 目录、安装、工具发现与调用契约 |
| `docs/oauth-grants.md` | current | OAuth 设备备注与单客户端撤销契约 |
| `docs/data-plane.md` | current | 南大数据面接入契约与数据格式 |
| `docs/data-adapters.md` | current | 数据源 adapter 接入与分块实现规范 |
| `docs/data-query-expansion.md` | current | 成绩、预警、培养方案和勤工助学查询资源契约 |
| `docs/portal-ui.md` | current | 门户信息架构、交互入口与视觉规范 |
| `docs/invariants.md` | current | 安全底线 |

## 4. 单一事实来源

| 主题 | 权威文档 |
| --- | --- |
| 工作纪律、目标模块允许依赖 | `AGENTS.md` |
| 文档骨架和写作规则 | `docs/AGENTS.md` |
| 目标模块边界和依赖矩阵 | `docs/architecture.md` |
| 下游身份断言与代理行为 | `docs/managed-mcp.md` |
| 浏览器提供者、自动登录握手与 CAS 交接 | `docs/browser-access.md` |
| Box 自动开通、文件交付控制面与清理契约 | `docs/file-delivery.md` |
| 可用 MCP 目录与工具发现 | `docs/mcp-catalog.md` |
| OAuth 设备备注与单客户端撤销 | `docs/oauth-grants.md` |
| 下游数据 resource、参数、DTO、token、错误码 | `docs/data-plane.md` |
| 数据源 adapter 的放置、接入和测试 | `docs/data-adapters.md` |
| 新增数据查询资源的 resource、scope、DTO 和来源 | `docs/data-query-expansion.md` |
| 门户页面职责、安装入口、UI 代码组织与视觉规则 | `docs/portal-ui.md` |
| 密钥、会话、OAuth、数据面安全底线 | `docs/invariants.md` |

## 5. 开发与验证

1. 先读 `AGENTS.md` 和对应契约文档，确认目标与非目标。
2. 实现与文档不一致时，先改文档并得到确认，再改代码。
3. 修改后运行 `npm run docs:check`、`npm run arch:check`、`npm run typecheck`、
   `npm test`；涉及数据库并发或 OAuth 时运行 `npm run test:integration`。
4. 契约或模块边界变化时，同步本索引、`docs/AGENTS.md` 职责表和对应契约文档。

## 6. 维护约定

- 实质性修改更新 frontmatter 的 `date`。
- 规则只写一处，其他文档链接过去。
- 新增/删除文档必须同步本索引和 `docs/AGENTS.md` 的职责表。
- 提交前按 `docs/AGENTS.md` 第 6 节人工检查。
