# Nova 文档索引

`AGENTS.md` 约束工作方式；`docs/` 解释代码结构无法表达的架构、策略、边界和否决方案。
本文件是文档入口，也是“当前”和“目标”的状态表。

## 1. 状态图例

| 状态 | 含义 |
| --- | --- |
| `current` | `HEAD` 已实现，文档描述现状 |
| `target` | 已确认的重构目标，尚未实现 |
| `contract` | 对外契约，文档内分段标注已落地与目标 |
| `—` | 规范或索引文档，不参与架构状态 |

`target` 文档不能当作调用说明使用；落地后必须改成 `current` 并更新本表。

## 2. 阅读路线

| 角色 | 顺序 |
| --- | --- |
| 新维护者 | `AGENTS.md` → `architecture.md` → `code-reading-guide.md` → 目标模块 README/`api.ts` → `invariants.md` |
| 安全评审 | `invariants.md` → `database-permissions.md` → `managed-mcp.md` → `data-plane.md` |
| 数据面设计 | `data-plane.md` → `architecture.md` → `managed-mcp.md` → `invariants.md` |
| 下游 MCP 接入 | `managed-mcp.md` → `data-plane.md` → 门户 `/docs` |
| 数据库/运维 | `database-permissions.md` → `invariants.md` → `README.md` 部署章节 |

## 3. 文档地图

| 文件 | 状态 | 用途 | 何时更新 |
| --- | --- | --- | --- |
| `AGENTS.md`（仓库根） | — | Agent 工作协议、模块边界、门禁 | 工作方式或模块表变化 |
| `docs/AGENTS.md` | — | 文档写作规范 | 文档骨架或门禁变化 |
| `docs/architecture.md` | current | 模块边界、依赖矩阵、请求生命周期 | 模块/依赖/装配变化 |
| `docs/managed-mcp.md` | current | 受管 MCP 身份与代理契约 | 端点、claims、scope、撤销语义变化 |
| `docs/data-plane.md` | target | 南大数据面契约 | 资源、适配器、token、错误语义变化 |
| `docs/invariants.md` | contract | 安全底线 | 密钥、会话、OAuth、数据面边界变化 |
| `docs/database-permissions.md` | current | 数据库角色、people 隔离、授权顺序 | 角色、迁移、视图/函数策略变化 |
| `docs/code-reading-guide.md` | current | 按角色和请求生命周期的阅读路线 | 目录结构或请求路径变化 |

## 4. 单一事实来源

| 主题 | 权威文档 |
| --- | --- |
| 工作纪律、门禁、模块允许依赖 | `AGENTS.md` |
| 文档骨架和写作规则 | `docs/AGENTS.md` |
| 模块边界、依赖矩阵、请求生命周期 | `docs/architecture.md` |
| 下游身份断言与代理行为 | `docs/managed-mcp.md` |
| 下游数据 resource、token、错误码 | `docs/data-plane.md` |
| 密钥、会话、OAuth、数据面安全底线 | `docs/invariants.md` |
| 数据库角色、people 隔离、授权顺序 | `docs/database-permissions.md` |
| 阅读顺序和常见误读 | `docs/code-reading-guide.md` |

## 5. 当前与目标

当前 `HEAD` 已实现身份面、OAuth、Agent 会话和受管 MCP 代理；`src/data/` 尚未创建。
`docs/data-plane.md` 描述的是数据面目标，不能当作现有 API 文档使用。

如果只把 `docs/` 带到新仓库，`current` 文档应视为上一版参考实现；新代码落地前，
相关条目应改为 `target` 或 `contract`，不要默认新仓库已经具备这些实现。

目标落地的判定标准：

1. `src/data/` 存在并通过 `arch:check`；
2. 数据 resource 有真实 adapter、测试和下游接入记录；
3. `data-plane.md` 的 `status` 改为 `current`，`planned_code` 改成真实路径；
4. `architecture.md`、`AGENTS.md` 和本索引同步更新。

## 6. 维护约定

- 实质性修改要更新 frontmatter 的 `date`。
- 规则只写一处，其他文档链接过去。
- 新增/删除文档必须同步本索引和 `docs/AGENTS.md` 的职责表。
- 提交前按 `docs/AGENTS.md` 第 6 节人工检查；`docs:check` 落地后改为自动检查。
