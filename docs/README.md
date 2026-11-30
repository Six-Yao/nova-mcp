# Nova 文档索引

`main` 分支只保存规范与目标，不保存实现代码。上一版完整实现和旧文档在 `archive`
分支，只作为参考，不自动成为新实现的约束。

## 1. 状态图例

| 状态 | 含义 |
| --- | --- |
| `target` | 已确认的目标，尚未实现 |
| `contract` | 对外接口或安全契约 |
| `current` | 实现分支中已落地，可验证；本分支默认不使用 |
| `—` | 规范或索引文档，不参与实现状态 |

## 2. 阅读路线

| 角色 | 顺序 |
| --- | --- |
| 新 Agent / 维护者 | `AGENTS.md` → `docs/AGENTS.md` → `architecture.md` → `invariants.md` |
| 身份/受管 MCP | `managed-mcp.md` → `invariants.md` → `architecture.md` |
| 数据面 | `data-plane.md` → `architecture.md` → `invariants.md` |
| 下游 MCP 接入 | `managed-mcp.md` → `data-plane.md` |
| 安全评审 | `invariants.md` → `managed-mcp.md` → `data-plane.md` |

## 3. 文档地图

| 文件 | 状态 | 用途 |
| --- | --- | --- |
| `AGENTS.md`（仓库根） | — | Agent 工作协议、目标模块、边界规则 |
| `docs/AGENTS.md` | — | 文档写作规范 |
| `docs/architecture.md` | target | 目标模块、依赖矩阵、能力边界 |
| `docs/managed-mcp.md` | contract | 受管 MCP 身份与代理契约 |
| `docs/data-plane.md` | target | 南大数据面契约 |
| `docs/invariants.md` | contract | 安全底线 |

## 4. 单一事实来源

| 主题 | 权威文档 |
| --- | --- |
| 工作纪律、目标模块允许依赖 | `AGENTS.md` |
| 文档骨架和写作规则 | `docs/AGENTS.md` |
| 目标模块边界和依赖矩阵 | `docs/architecture.md` |
| 下游身份断言与代理行为 | `docs/managed-mcp.md` |
| 下游数据 resource、token、错误码 | `docs/data-plane.md` |
| 密钥、会话、OAuth、数据面安全底线 | `docs/invariants.md` |

## 5. 实现落地时

1. 先读 `AGENTS.md` 和对应契约文档，确认目标与非目标。
2. 建立代码结构、测试和门禁；不要从 `archive` 直接复制实现。
3. 实现与文档不一致时，先改文档并得到确认，再改代码。
4. 把对应文档的 `status` 改为 `current`，用真实 `code` 替换 `planned_code`。
5. 同步更新本索引和 `docs/AGENTS.md` 的职责表。

## 6. 维护约定

- 实质性修改更新 frontmatter 的 `date`。
- 规则只写一处，其他文档链接过去。
- 新增/删除文档必须同步本索引和 `docs/AGENTS.md` 的职责表。
- 提交前按 `docs/AGENTS.md` 第 6 节人工检查。
