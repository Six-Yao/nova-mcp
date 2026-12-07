---
date: 2026-12-07
status: current
code:
  - src/data/adapters/academic.ts
  - src/data/adapters/workstudy.ts
  - src/data/api.ts
  - src/data/registry.ts
  - src/auth/sessionAccess.ts
  - src/core/config.ts
  - src/index.ts
---

# Data Adapters

## 是什么

数据接口按数据源分块实现，统一挂在 `data` 模块的 adapter registry 下。每个 adapter
声明 resource、校验参数、使用用户 active 会话取数，并把上游数据规范化为稳定 DTO。
HTTP 入口统一是 `/nju/v1/resources/:namespace/:resource`，不为每个数据源新增路由或
MCP 工具。

当前发布的 block 包括 `academic/timetable`、`academic/grades`、`academic/warnings`、
`academic/program`、`academic/programs` 和 `workstudy/*`。考试、图书馆等 resource
尚未发布；新增时按本文件契约追加。

## 契约

### 放置位置

- 数据源 adapter：`src/data/adapters/<namespace>.ts`。
- 每个 adapter 文件导出 `RESOURCES`，作为数据目录、仓库资源表和公开 `/docs` 的单一
  来源。
- 同一数据源的解析辅助：`src/data/adapters/<namespace>/` 内部文件。
- 公共类型仍放 `src/core/domain.ts`；跨模块窄接口放 `src/core/contracts.ts`。
- adapter 从 `src/data/api.ts` 导出，由 `src/index.ts` 注册到 `DataRegistry`。

不使用 `src/utils/`。数据源逻辑属于 `data` 模块，放在跨模块桶里会绕过依赖边界和
SQL/会话访问约束。

### Adapter 形状

adapter 实现：

```text
namespace
resources[]
read({ userId, resource, params })
```

每个 resource descriptor 声明 `namespace`、`resource`、`schema`、`version`、
`scope`、`params`、`description`、`dataExample` 和 `schemaFields`。`dataExample`
展示脱敏的完整响应示例，`schemaFields` 逐项说明 `data` 字段的路径、类型和含义；
两者只用于门户 API 文档，不进入发现端点，也不代表真实用户数据。

adapter 可以做：

1. 校验已声明参数，拒绝未知参数和越界值；
2. 通过注入的 `NjuSessionAccess` 使用用户 active 会话访问固定上游；
3. 解析 JSON 或 HTML，提取领域字段；
4. 输出稳定 DTO，丢弃不必要字段和原始错误；
5. 返回 `INVALID_PARAMS`、`UPSTREAM_UNAVAILABLE` 等稳定错误。

adapter 不负责 token 验签、安装检查、scope 检查、限流、缓存和审计；这些由数据面
统一完成。

### 会话边界

`NjuSessionAccess.withSession` 接收 adapter 声明的固定上游 origin 列表，并自动把
配置的 CAS origin 加入允许集合。会话层用 CookieJar 保存 CAS 与 ehall 的平台 Cookie，
只在允许 origin 内跟随重定向；重定向到其他 origin 直接失败。

调用方不能传入 `Cookie` 或 `Authorization`。如果重定向最终落在 CAS 登录页，说明
CASTGC 已失效，会话层过期该会话并返回 `NO_ACTIVE_SESSION`，不把登录页当数据返回。

### Ehall 课表块

```text
namespace = academic
resource  = timetable
scope     = nju-academic:read
params    = ["term"]，可选，格式 YYYY-YYYY-1|2
schema    = nju.academic.timetable，version 1
```

上游配置：

- `NOVA_ACADEMIC_BASE_URL`：ehallapp origin，例如
  `https://ehallapp.nju.edu.cn`；未设置时 resource 仍注册，但读取返回
  `UPSTREAM_UNAVAILABLE`。
- `NOVA_ACADEMIC_ROLE_ID`：课表应用角色；默认值见 `src/core/config.ts`，角色变化时
  由部署覆盖。
- `NOVA_ACADEMIC_WARNING_ROLE_ID`、`NOVA_ACADEMIC_PROGRAM_ROLE_ID`：学业预警和
  培养方案应用角色；默认值见 `src/core/config.ts`。
- `NOVA_WORKSTUDY_BASE_URL`：勤工助学 origin；未设置时复用
  `NOVA_ACADEMIC_BASE_URL`。

取数顺序：

1. 打开 `wdkb` 应用首页，跟随 CAS 重定向建立 ehall 会话；
2. 切换到配置的课表角色；
3. 未传 `term` 时读取当前学期，不能把空值透传给上游；
4. 分页读取该学期课表；
5. 从 `ZCXQJCDD` 解析星期、节次、周次和地点。

返回 `data`：

```json
{
  "courses": [{
    "id": "2026-2027-1-00000000H-001",
    "name": "示例课程",
    "teacher": "示例教师",
    "location": "仙I-101",
    "weekday": 1,
    "startSection": 1,
    "endSection": 2,
    "weeks": [1, 2, 3, 4]
  }]
}
```

约束：

- 同一教学班的多个上课时段输出为多条 `courses`，`id` 相同；下游按具体时段渲染。
- 上游返回空列表时返回 `courses: []`，不伪造课程。
- 上游不可达、非 2xx、分页不完整或不可解析时返回 `UPSTREAM_UNAVAILABLE`。
- 下游只依赖稳定 DTO，不依赖 ehall 字段名。

### 增量步骤

1. 确认数据源、resource 名、scope、参数和 schema 版本。
2. 在对应 adapter 中增加 descriptor 和读取分支。
3. 如果新增数据源，在 `src/index.ts` 注册 adapter。
4. 更新 [`data-plane.md`](./data-plane.md) 的 DTO；资源目录由 `RESOURCES` 生成，不手写。
5. 运行 `npm run docs:data` 重新生成资源目录。
6. 添加参数校验、规范化、上游失败和空数据测试。
7. 跑 `docs:check`、`arch:check`、`typecheck`、`test`。

### 测试边界

- adapter 单测直接注入 fake `NjuSessionAccess`，不连接真实南大系统。
- 会话层单测用 fake fetch 模拟 CAS → ehall 的 Cookie 与 302，不接触真实凭据。
- 测试固定上游响应样本，不把真实用户数据写入 fixture。
- 数据面的 token、scope、用户隔离、缓存和审计测试由 `test/dataPlane.test.ts` 覆盖。
- 新增 resource 时至少覆盖：声明可发现、未知参数拒绝、正常规范化、上游失败。

## 安全与错误

- 只通过 `NjuSessionAccess` 取数，adapter 不接触 CASTGC、门户 Cookie 或 OAuth token。
- 不接受调用方传 URL、host、method 或自定义 header。
- 重定向只允许 adapter 声明的 origin 与 CAS origin，避免 SSRF 和 CASTGC 外泄。
- 不把上游原始 payload、HTML、Cookie 或错误正文返回给下游。
- 不把不同用户的数据放进共享缓存或共享 adapter 状态。
- 新增上游时必须明确认证方式、错误语义和数据归属；不清楚时先停下来确认。

## 曾经否决的方案

- **把所有数据源放进 `utils/`。** 会绕过模块边界，最终变成无法审计的共享桶。
- **每个数据接口新增一个 HTTP 路由。** 路由会随数据源膨胀，授权和错误逻辑重复。
- **每个数据接口新增一个 MCP 工具。** `tools.ts` 会变成数据本体表，第三方无法扩展。
- **让第三方 adapter 在 Nova 内执行。** 需要运行不可信代码并暴露会话句柄。
- **直接把上游原始 JSON 透给下游。** 字段不稳定，容易泄露内部结构。
- **在安装时预热并缓存全量数据。** 课表等数据会变化，按需拉取更可靠。
- **会话层直接返回上游登录页。** 下游会把 HTML 当数据，且掩盖会话失效。
