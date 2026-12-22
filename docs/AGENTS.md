# 文档维护规范

本文件约束 `docs/` 下的规范与契约文档。目标只有一个：文档只写代码结构表达不了的
定位、边界、接口、不变量和目标行为，让人和 Agent 用同一套骨架维护。

`main` 分支保存当前实现、规范与契约。`archive` 分支中的旧文档和代码只作为参考，
不自动成为当前实现的约束。

## 1. 文档职责

| 文件 | 职责 |
| --- | --- |
| `README.md` | 文档索引、状态图例、阅读路线、单一事实来源 |
| `AGENTS.md` | 本规范 |
| `architecture.md` | 目标模块、依赖矩阵、能力边界 |
| `managed-mcp.md` | 受管 MCP 身份与代理契约 |
| `browser-access.md` | 浏览器提供者、自动登录握手、CAS 交接与撤销契约 |
| `file-delivery.md` | Box 自动开通、文件交付控制面与清理契约 |
| `mcp-catalog.md` | 主 MCP 的 MCP 目录、安装、工具发现与调用契约 |
| `oauth-grants.md` | OAuth 设备备注与单客户端撤销契约 |
| `data-plane.md` | 南大数据面契约 |
| `data-adapters.md` | 数据源 adapter 接入与分块实现规范 |
| `data-query-expansion.md` | 成绩、预警、培养方案和勤工助学查询资源契约 |
| `portal-ui.md` | 门户信息架构、交互入口、UI 代码组织与视觉规范 |
| `invariants.md` | 密钥、会话、OAuth、受管 MCP、数据面、数据库、HTTP 的安全底线 |

## 2. 状态标记

规范与契约文档必须有 YAML frontmatter：

```yaml
---
date: 2026-11-30
status: target
planned_code:
  - src/data/api.ts
  - src/mcp/proxy.ts
---
```

| 字段 | 规则 |
| --- | --- |
| `date` | 最后一次实质性修改日期，格式 `YYYY-MM-DD` |
| `status` | `target`、`contract`；实现落地后才使用 `current` |
| `code` | 仅 `current` 使用；描述实现分支中真实存在的代码路径 |
| `planned_code` | `target` / `contract` 使用；表示计划中的实现位置，不要求存在 |

- `current`：描述当前分支已经落地、可验证的行为。
- `target`：已经和用户确认、但尚未实现的设计。不能写成“现在就是这样”。
- `contract`：对外接口或安全契约。实现落地后可以保留为契约，也可以拆成 `current`。

实现分支落地后，把对应文档的 `status` 改为 `current`，用真实的 `code` 替换
`planned_code`，并更新 `docs/README.md`。

## 3. 文档骨架

架构文档固定四段，正文不能为空：

```markdown
# Architecture

## 是什么

## 边界与依赖

## 关键决策

## 曾经否决的方案
```

对外契约文档使用：

```markdown
# Data Plane

## 是什么

## 契约

## 安全与错误

## 曾经否决的方案
```

阅读指南必须从 `## 是什么` 开始，其余章节按任务组织。一级标题使用英文 Title Case，
并与文件名对应（保留 `MCP`、`OAuth` 等缩写）；正文使用简体中文。安全/运维类文档可以
按机制组织章节，但必须有 `## 曾经否决的方案`。

## 4. 写作规则

- **只写代码结构不能说明的内容。** 定位、边界、接口、设计意图、关键不变量（原因与
  后果）、错误语义、否决方案。不要复述源码已经明示的文件分工、字段清单、方法枚举、
  正则、参数常量、SQL 或逐行实现步骤。
- **不重复、不手抄。** 每条规则只在一处定义；其他文档用相对路径链接。
- **目标文档只写目标与契约。** 需要参考旧实现时指向 `archive`，并明确它只是参考。
- **当前文档写现状。** `current` 文档用现在时描述已落地行为，不写变更叙事、
  过程记录或未落地的 `TODO`。
- **目标文档要显式。** `target` 文档写清“目标是什么、非目标是什么、为什么现在
  不做”，不能把目标混进已实现段落。
- **不用“不是……而是……”的冗余表达。** 直接写结论和理由。
- **示意图少写代码细节。** 架构图优先使用模块职责、概念名、数据流，避免堆函数名、
  内部变量和底层系统调用。
- **每条断言可验证。** 不写无法从契约、测试或实现分支确认的“应该”“大概”。
- **代码和标识符用英文，叙述用简体中文。**
- **不要用 `utils` 作为跨模块桶。** 文档和目录都按职责命名。
- **不写秘密。** 不出现 `.env` 内容、master key、密码、CASTGC、原始 token、真实
  用户数据。
- **控制长度。** 单篇超过约 300 行，或明显包含多个独立机制时按机制拆分。

## 5. 变更耦合

| 改动 | 必须同步 |
| --- | --- |
| 目标模块、依赖矩阵、装配顺序 | `architecture.md`、`AGENTS.md` 模块表 |
| 受管 MCP 端点、断言 claims、scope | `managed-mcp.md`、`invariants.md` |
| 数据 resource、scope、错误码、token | `data-plane.md`、`invariants.md` |
| 安全边界变化 | `invariants.md` + 对应的 `managed-mcp.md` / `data-plane.md` |
| 门户路由、安装入口、页面信息层级 | `portal-ui.md`、`managed-mcp.md` |
| 新增文档 | `docs/README.md`、本文件职责表 |
| 实现落地 | 对应文档 `status`、`code` / `planned_code`、`docs/README.md` |

## 6. 评审清单

- [ ] frontmatter 完整，`date`、`status` 合法；`planned_code` 只用于目标/契约文档。
- [ ] 一级标题与文件名对应，必填章节非空。
- [ ] `target` / `contract` / `current` 没有混写。
- [ ] 没有复述源码、字段清单、SQL 或逐行步骤。
- [ ] 规则只在一处定义，其他位置用链接。
- [ ] 相对链接可解析，没有指向已删除文件。
- [ ] 没有秘密、真实用户数据或不可验证的断言。
- [ ] 单篇没有膨胀到需要拆分。

## 7. 机械门禁

`npm run docs:check` 已接入 `pretest`，校验：

1. frontmatter 字段和 `status` 枚举；
2. 一级标题与文件名对应；
3. 必填章节存在且非空；
4. `current` 文档的 `code` 路径存在；`planned_code` 只出现在目标/契约文档；
5. 相对链接可解析；
6. 文档中没有秘密和真实用户数据；
7. `data-plane.md` 的资源目录与 adapter 导出的 `RESOURCES` 一致。

此外仍需按第 6 节做人工检查，并运行 `npm run arch:check`、`npm run typecheck`、
`npm test`。
