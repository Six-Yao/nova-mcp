# 文档维护规范

本文件约束 `docs/` 下的架构与契约文档。目标只有一个：文档只写代码结构表达不了的
定位、边界、意图、不变量和否决方案，让人和 Agent 用同一套骨架维护。

`src/<module>/README.md` 是模块内的导览，规则更轻；它不替代本目录的架构文档。

## 1. 文档职责

| 文件 | 职责 |
| --- | --- |
| `README.md` | 文档索引、状态图例、阅读路线、单一事实来源 |
| `AGENTS.md` | 本规范 |
| `architecture.md` | 模块边界、依赖矩阵、请求生命周期、装配顺序 |
| `managed-mcp.md` | 受管 MCP 的身份与代理契约 |
| `data-plane.md` | 南大数据面的目标契约 |
| `invariants.md` | 密钥、会话、OAuth、受管 MCP、数据面、数据库、HTTP 的安全底线 |
| `database-permissions.md` | 数据库角色、people 隔离、迁移与授权顺序 |
| `code-reading-guide.md` | 按角色和请求生命周期的阅读路线 |

## 2. 状态标记

架构与契约文档必须有 YAML frontmatter：

```yaml
---
date: 2026-11-30
status: current
code:
  - src/core/api.ts
  - src/persistence/api.ts
---
```

| 字段 | 规则 |
| --- | --- |
| `date` | 最后一次实质性修改日期，格式 `YYYY-MM-DD` |
| `status` | `current`、`target` 或 `contract` |
| `code` | 文档描述的、仓库内真实存在的代码路径，至少 1 项 |
| `planned_code` | 仅 `target` 文档可用；重构完成后必须改成真实路径 |

- `current`：描述 `HEAD` 已实现的行为。每条断言都必须能在仓库中验证。
- `target`：已经和用户确认、但尚未实现的设计。不能写成“现在就是这样”。
- `contract`：对外契约。文档内必须分段标明哪些已落地、哪些是目标。

目标文档落地后，必须把 `status` 改成 `current`，删除或替换 `planned_code`，并同步
更新 `docs/README.md` 的状态表。

## 3. 文档骨架

架构文档固定四段，正文不能为空：

```markdown
# Architecture

## 是什么

## 边界与依赖

## 关键决策

## 曾经否决的方案
```

对外协议契约文档使用：

```markdown
# Data Plane

## 是什么

## 契约

## 安全与错误

## 曾经否决的方案
```

阅读指南必须从 `## 是什么` 开始，其余章节按任务组织。一级标题使用英文
Title Case，并与文件名对应（保留 `MCP`、`OAuth` 等缩写）；正文使用简体中文。
数据库/运维文档可以从 `## 是什么` 开始，按机制组织章节，但必须有
`## 曾经否决的方案`。

## 4. 写作规则

- **只写代码结构不能说明的内容。** 定位、模块边界、设计意图、关键不变量（原因与
  后果）、错误语义、否决方案。不要复述源码已经明示的文件分工、字段清单、方法枚举、
  正则、参数常量、SQL、提示词全文或逐行实现步骤。
- **不重复、不手抄。** 每条规则只在一处定义；其他文档用相对路径链接。接口形状、
  配置键和迁移文件以源码/迁移为准。
- **只看 `HEAD`，只写现状。** `current` 文档用现在时描述已落地行为，不写变更叙事、
  过程记录或 `后续演进（TODO）` 清单。回归原因可以写成“缺少 X 会导致 Y”。
- **目标要显式。** `target` 文档必须写清“现状是什么、目标是什么、为什么现在不做”，
  不能把目标混进 `current` 段落。
- **不用“不是……而是……”的冗余表达。** 直接写结论和理由。
- **示意图少写代码细节。** 架构图优先使用模块职责、概念名、数据流，避免堆函数名、
  内部变量和底层系统调用。
- **每条断言可验证。** 不写无法从仓库、迁移、测试或运行结果确认的“应该”“大概”。
- **代码和标识符用英文，叙述用简体中文。** 不造中英混排的新术语。
- **不要用 `utils` 作为跨模块桶。** 文档和目录都按职责命名；`utils` 只能作为模块
  内部私有目录。
- **不写秘密。** 文档里不出现 `.env` 内容、master key、密码、CASTGC、原始 token、
  真实用户数据。
- **控制长度。** 单篇超过约 300 行，或明显包含多个独立机制时按机制拆分；200 行
  左右开始考虑。拆分后必须在 `docs/README.md` 登记。

## 5. 变更耦合

| 改动 | 必须同步 |
| --- | --- |
| 模块边界、依赖矩阵、装配顺序 | `architecture.md`、`AGENTS.md` 模块表、`scripts/check-architecture.mjs` |
| 受管 MCP 端点、断言 claims、scope | `managed-mcp.md`、`invariants.md`、门户 `/docs` 文案 |
| 数据 resource、scope、错误码、token | `data-plane.md`、`invariants.md`、下游接入文案 |
| 数据库角色、迁移顺序、people 隔离 | `database-permissions.md`、`code-reading-guide.md`、迁移校验测试 |
| 新增模块 | `docs/README.md`、`architecture.md`、`AGENTS.md`、模块 README、`arch:check` |
| 新增命令或门禁 | `AGENTS.md`、CI/`package.json` |
| 安全边界变化 | `invariants.md` + 对应的 `managed-mcp.md` / `data-plane.md` |

## 6. 评审清单

- [ ] frontmatter 完整，`date`、`status`、`code` 合法；`code` 路径真实存在。
- [ ] 一级标题与文件名对应，必填章节非空。
- [ ] `current` 与 `target` 没有混写；目标文档有明确的落地条件。
- [ ] 没有复述源码、字段清单、SQL 或逐行步骤。
- [ ] 规则只在一处定义，其他位置用链接。
- [ ] 相对链接可解析，没有指向已删除文件。
- [ ] 没有秘密、真实用户数据或不可验证的断言。
- [ ] 单篇没有膨胀到需要拆分。

## 7. 机械门禁（建议）

当前仓库只有 `arch:check`、`typecheck` 和测试门禁。建议后续增加
`npm run docs:check`，校验：

1. frontmatter 字段和 `status` 枚举；
2. 一级标题与文件名对应；
3. 必填章节存在且非空；
4. `code` 路径存在，`planned_code` 只出现在 `target` 文档；
5. 相对链接可解析；
6. `current` 文档不包含 `TODO`、`后续演进` 等未落地标记。

在脚本落地前，按第 6 节人工检查。脚本落地后应挂到 `pretest` 或 CI。
