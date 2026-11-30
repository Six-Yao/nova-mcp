---
date: 2026-11-30
status: current
code:
  - src/mcp/proxy.ts
  - src/auth/sessionService.ts
  - src/auth/sessionAccess.ts
  - src/oauth/service.ts
  - src/persistence/store.ts
  - src/data/api.ts
  - src/data/registry.ts
  - src/data/plane.ts
  - src/data/adapters/academic.ts
  - src/portal/pages.ts
  - src/server/http.ts
  - src/index.ts
---

# Data Plane

## 是什么

数据面让第三方 MCP 在不接触 CASTGC、门户 Cookie 或 Nova access token 的前提下，按
用户授权读取南大数据。模型是**按需拉取**：上游在工具执行期间，用短期 data token 调
Nova 的资源端点；Nova 用该用户的 active 南大会话取数，规范化后返回。

本文定义接入契约：用户安装或授权 MCP 时整体确认本次能力，不逐项勾选数据 scope；
具体读取哪些数据由子 MCP 在运行时按需决定。

## 范围与边界

当前实现：

- 受管 MCP 注册时声明 `allowed_scopes`，作为它能使用的数据能力上限。
- Agent 安装整体授予 `allowed_scopes`；OAuth 安装整体授予该客户端已授权且不超过
  `allowed_scopes` 的 scope；OAuth 授权页整体授予本次请求的全部 scope。
- 子 MCP 在工具执行时只调用自己需要的 resource；data token 随代理请求签发。
- 第三方开发者文档列出稳定的 endpoint、参数、schema 和 DTO。

当前不提供：

- 不提供 `library` / `card` 适配器，也不承诺它们的上游接口。
- 不做按 resource 单独申请 data token 的 token exchange。
- 不把数据塞进身份断言，也不向第三方开放任意 URL 代理。
- 不因文档存在就宣称上游数据已验证；academic 上游仍需实测。

## 契约

### 授权模型

1. 管理员注册 MCP 时设置 `allowed_scopes`，例如 `nju-academic:read`。
2. Agent 安装时授予 `allowed_scopes` 全部；OAuth 授权页整体授予客户端本次请求的
   全部 scope，安装时只保留 `allowed_scopes` 内的部分。
3. 用户整体确认本次 scope 集合，不再由用户勾选或填写子集。
4. 代理每个 `/mcp/<slug>` 请求时，签发包含安装 scope 的短期 data token。
5. 子 MCP 根据工具实际需要调用数据 resource；数据面逐请求校验 scope、安装和会话。

scope 仍然是授权上限，不是调用清单。一个 MCP 声明 `nju-academic:read` 后，可以在
需要时调用课表、考试或成绩中的任意一个，但不能越过安装范围调用其他数据域。

### 端点

```http
GET /nju/v1/resources
GET /nju/v1/resources/:namespace/:resource
Authorization: Bearer <data token>
```

发现端点按 token 的 scope 过滤，只返回调用方有权访问的 resource：

```json
{
  "resources": [
    {
      "namespace": "academic",
      "resource": "timetable",
      "schema": "nju.academic.timetable",
      "version": 1,
      "scope": "nju-academic:read",
      "params": ["term"]
    }
  ]
}
```

资源端点返回薄信封，`data` 的字段由 adapter 的 schema 定义：

```json
{
  "schema": "nju.academic.timetable",
  "version": 1,
  "resource": "nju://academic/timetable?term=2026-2027-1",
  "retrievedAt": "2026-11-30T02:00:00.000Z",
  "data": {}
}
```

`v1` 是 API 版本；`schema` + `version` 是资源数据版本。破坏性 schema 变化必须提升
`version` 或新增 resource 名，并保留旧版本的弃用窗口；不能静默改字段含义。

### 资源目录

| resource | scope | params | schema |
| --- | --- | --- | --- |
| `academic/timetable` | `nju-academic:read` | `term`（可选） | `nju.academic.timetable` v1 |
| `academic/exams` | `nju-academic:read` | `term`（可选） | `nju.academic.exams` v1 |
| `academic/grades` | `nju-academic:read` | `term`（可选） | `nju.academic.grades` v1 |

`term` 必须形如 `2026-2027-1`，即 `YYYY-YYYY-1|2`。省略时由 adapter 决定默认学期。

`library` 和 `card` 当前没有 resource，也不会出现在 OAuth metadata 中。调用未注册的
namespace/resource 返回 `RESOURCE_NOT_FOUND`。

### 数据格式

信封字段固定为 `schema`、`version`、`resource`、`retrievedAt`、`data`。
`academic/timetable` 示例：

```json
{
  "schema": "nju.academic.timetable",
  "version": 1,
  "resource": "nju://academic/timetable?term=2026-2027-1",
  "retrievedAt": "2026-11-30T02:00:00.000Z",
  "data": {
    "courses": [{
      "id": "course-1", "name": "示例课程", "teacher": "示例教师",
      "location": "示例楼 101", "weekday": 1, "startSection": 1,
      "endSection": 2, "weeks": [1, 2, 3]
    }]
  }
}
```

`academic/exams` 的 `data`：

```json
{
  "exams": [{
    "courseId": "course-1", "courseName": "示例课程",
    "date": "2027-01-10", "startTime": "09:00", "endTime": "11:00",
    "location": "示例楼 101", "seat": "A-01"
  }]
}
```

`academic/grades` 的 `data`：

```json
{
  "grades": [{
    "courseId": "course-1", "courseName": "示例课程",
    "credit": 3, "score": 90, "gradePoint": 4, "term": "2026-2027-1"
  }]
}
```

字符串字段缺失时返回空串；成绩的 `credit`、`score`、`gradePoint` 缺失时为 `null`；
课表的数值字段缺失时为 `0`。下游不要把空值当作真实成绩或真实排课。

### 命名

- `namespace` 是数据源/领域，例如 `academic`。
- `resource` 是领域内资源，例如 `timetable`、`exams`、`grades`。
- `namespace` / `resource` 使用小写字母、数字和连字符；核心只做格式校验和注册表
  查找，不解释领域语义。
- 规范 URI 是 `nju://<namespace>/<resource>?<params>`；HTTP 路径与它一一对应。
- adapter 声明每个 resource 接受的参数和校验规则；核心只透传声明过的参数，不把
  任意 query string 交给适配器。

### Scope

scope 按域，不按字段或功能：

```text
nju-academic:read     课表、考试、成绩
nju-library:read      借阅、馆藏（未提供）
nju-card:read         一卡通余额、流水（未提供）
```

- 每个 resource 声明一个必需 scope。
- 受管 MCP 的 `allowed_scopes` 是它能申请的上限。
- 安装 scope 是本次整体授予的集合：Agent 安装等于 `allowed_scopes`，OAuth 安装等于
  客户端已授权 scope 与 `allowed_scopes` 的交集；data token 的 scope 等于安装 scope。
- v1 数据面只读；写操作需要单独设计审批、幂等和审计，不复用 `:read`。
- 只有存在已注册 resource 的 scope 会出现在对外 metadata 和开发者文档中。
- scope 字符集沿用现有断言校验：字母、数字、`:`、`_`、`-`。因此域前缀用
  `nju-academic`，不用 `nju.academic`。

### Data token

代理在每次 `/mcp/<slug>` 请求通过 `authorizeManagedMcp` 后，同时签发：

1. 身份断言：`aud=<audience>`，给上游确认用户和 principal；
2. data token：`aud=nova-data`，给上游调用数据面。

data token 通过 `X-Nova-Data-Token` 请求头转发给上游，不写进断言、不暴露给浏览器。
上游调用数据面时把它放进 `Authorization: Bearer <token>`。claims：

```text
aud = nova-data
sub / nju_sub
principal_kind / principal_id
managed_mcp_id
installation_id
scope
jti
iat / exp（默认 90 秒，可配置为 60–120 秒）
```

数据面只接受 `aud=nova-data`；身份断言（`aud=<slug>`）不能直接当 data token 使用。
data token 也不能访问 `/mcp` 或 `/mcp/<slug>`。

### 适配器

适配器是数据源的最小归属单元，不是每个功能一个：

```text
academic adapter
  timetable -> nju-academic:read
  exams     -> nju-academic:read
  grades    -> nju-academic:read
```

适配器职责：

1. 声明 `namespace`、resource、必需 scope、schema 版本和参数；
2. 校验参数，拒绝未声明或越界输入；
3. 通过 `NjuSessionAccess` 使用用户会话访问目标系统；
4. 把原始页面/接口规范化成稳定 DTO，剥掉不必要字段；
5. 返回 `UPSTREAM_UNAVAILABLE` 等稳定错误，不把原始错误或 URL 透给下游。

适配器不负责用户认证、安装检查、token 验签、限流和审计；这些由数据面统一做。新增
同一数据源的新查询只改适配器内部路由；新增数据源才加一个 adapter。

### 错误

统一错误形状：

```json
{
  "error": {
    "code": "SCOPE_REQUIRED",
    "message": "需要 nju-academic:read。",
    "requestId": "..."
  }
}
```

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `INVALID_PARAMS` | 参数缺失、格式错误或未声明 |
| 401 | `AUTH_REQUIRED` | data token 缺失、签名错误或过期 |
| 403 | `ACCESS_DENIED` | 无 active 会话、安装已撤销、属性不满足 |
| 403 | `SCOPE_REQUIRED` | token scope 不覆盖该 resource |
| 404 | `RESOURCE_NOT_FOUND` | namespace/resource 未注册或未发布 |
| 424 | `UPSTREAM_UNAVAILABLE` | 南大系统不可用或返回不可解析 |
| 429 | `RATE_LIMITED` | 超过 principal/resource 限流 |
| 500 | `INTERNAL` | 未分类错误，不泄露内部细节 |

`requestId` 用于支持排障；日志可以记录 requestId、resource、principal、耗时和错误码，
不记录数据正文。

## 安全与错误

- **不做通用代理。** 只接受注册表里的 namespace/resource 和声明过的参数；不接受
  调用方传完整 URL、host、method 或自定义 header。
- **每次复检。** 验签之外，还要重新确认用户 active 南大会话、安装未撤销、scope 覆盖。
  不能只信 token 内的快照。
- **短 TTL。** data token 默认 90 秒，可配置为 60–120 秒；上游应在工具执行期间使用，
  不缓存 token。
- **按用户隔离。** 缓存键至少包含 `user_id`、principal、resource、参数和 schema
  版本；禁止跨用户命中。登出/卸载后清理该用户缓存，短 TTL 兜底。
- **限流。** 按 principal + resource 限流；上游系统配额由适配器单独控制。
- **审计。** 记录 `nju_data_read` 事件：用户、principal、MCP、namespace/resource、
  状态、耗时、字节数；不记录 payload、CASTGC、Cookie、token。
- **保留期。** 数据面只授权实时访问，不授权长期保存；下游契约必须写明 retention，
  卸载后下游应删除缓存。技术上无法强制下游删除，短 TTL 和审计是兜底。
- **部署。** 建议挂在同一 ingress 下的 `/nju/v1/...`，不一定新开 TCP 端口；上游必须
  能通过 HTTPS 访问该路径，且不能借数据面访问内网元数据地址。

## 曾经否决的方案

- **把数据放进身份断言。** 体积、时效、隐私和 schema 耦合都不可控；断言只表达身份。
- **把 CASTGC 或门户 Cookie 转给上游。** 上游泄露即拥有用户全部校内权限。
- **开放通用 HTTP 代理。** 下游可以拼任意 URL，等于把 SSRF 和越权面交出去。
- **第三方自带 adapter，Nova 沙箱执行。** 核心不枚举数据源，但要运行不可信代码并
  提供会话句柄，blast radius 不可接受。
- **第三方直接拿系统级短期会话。** Nova 不枚举，但下游可以冒充用户访问整个系统。
- **Nova 为每种数据注册一个 MCP 工具。** `tools.ts` 会变成数据本体表，第三方无法
  自助扩展；数据面用通用 resource 路由。
- **全局 `Course` / `Grade` / `Exam` 统一模型。** 不同系统语义和版本节奏不一致；
  每个 adapter 拥有自己的 schema，核心只认信封。
- **安装时预推送快照。** 课表、余额等数据会过期；按需拉取更可靠。
- **按字段或按功能拆 scope。** scope 会爆炸；按域授权，adapter 内部再细分。
- **安装时让用户逐项选择数据 scope。** 用户无法判断内部 resource 语义；由 MCP 声明
  能力上限、运行时按需取数更可控。
- **跨用户共享缓存。** 降低取数成本，但会造成数据串线和隐私泄露。
