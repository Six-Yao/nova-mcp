---
date: 2026-11-30
status: current
code:
  - src/mcp/proxy.ts
  - src/auth/sessionService.ts
  - src/auth/sessionAccess.ts
  - src/persistence/api.ts
  - src/server/http.ts
  - src/data/api.ts
  - src/data/registry.ts
  - src/data/plane.ts
  - src/data/adapters/academic.ts
  - db/migrations/001_initial.sql
---

# Data Plane

## 是什么

数据面让第三方 MCP 在不接触 CASTGC、门户 Cookie 或 Nova access token 的前提下，按
用户授权读取南大数据。它解决的是“上游已经知道是谁，但拿不到数据”的缺口。

模型是**按需拉取**：上游在工具执行期间，用短期 data token 调 Nova 的资源端点；
Nova 用该用户的 active 南大会话取数，规范化后返回；核心不预推送、不在断言里塞数据。

## 边界与依赖

```text
MCP Host ── /mcp/<slug> ──► mcp 代理 ──► 上游 MCP
                                          │  工具执行
                                          ▼
                                   GET /nju/v1/resources/...
                                          │
                                          ▼
                                       data 模块
                                          │  验签、复检、路由
                                          ▼
                                   adapter（academic/library/...）
                                          │  使用用户 active 会话
                                          ▼
                                      南大系统
```

| 模块 | 职责 |
| --- | --- |
| `mcp` | 鉴权、安装检查、签身份断言、签 data token、转发 |
| `data` | resource registry、参数校验、adapter 调度、信封、缓存、审计 |
| `auth` | 提供 `NjuSessionAccess`：用指定用户会话执行一次取数；不暴露 CAS 内部 |
| `persistence` | 可选的缓存/审计端口；SQL 仍只在这里 |
| `server` | 挂载 `/nju/v1/resources` 路由，不做业务判断 |

`data` 不 import `auth` 内部，也不 import `pg`。它依赖 `core` 和 `persistence` 的
窄端口，`NjuSessionAccess` 由组合根注入。依赖方向仍受 `arch:check` 约束。

## 契约

### 端点

```http
GET /nju/v1/resources
GET /nju/v1/resources/:namespace/:resource
Authorization: Bearer <data token>
```

发现端点按 token 的 scope 过滤，只返回调用方有权访问的资源：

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

### 命名

- `namespace` 是数据源/领域，例如 `academic`、`library`、`card`。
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
nju-library:read      借阅、馆藏
nju-card:read         一卡通余额、流水
```

- 每个 resource 声明一个必需 scope。
- 受管 MCP 的 `allowed_scopes` 是它能申请的上限。
- 安装 scope 是 `allowed_scopes` 的子集；data token 的 scope 又是安装 scope 的子集。
- v1 数据面只读；写操作需要单独设计审批、幂等和审计，不复用 `:read`。
- scope 字符集沿用现有断言校验：字母、数字、`:`、`_`、`-`。因此域前缀用
  `nju-academic`，不用 `nju.academic`；需要点号时要先改校验和迁移，不能只改文档。

### Data token

代理在每次 `/mcp/<slug>` 请求通过 `authorizeManagedMcp` 后，同时签发：

1. 身份断言：`aud=<audience>`，给上游确认用户和 principal；
2. data token：`aud=nova-data`，给上游调用数据面。

data token 通过 `X-Nova-Data-Token` 请求头转发给上游，不写进断言、不暴露给浏览器。
建议 claims：

```text
aud = nova-data
sub / nju_sub
principal_kind / principal_id
managed_mcp_id
scope
jti
iat / exp（60–120 秒）
```

数据面只接受 `aud=nova-data`；身份断言（`aud=<slug>`）不能直接当 data token 使用。
data token 也不能访问 `/mcp` 或 `/mcp/<slug>`。v1 使用双 token；需要更强隔离时再上
RFC 8693 token exchange 或 mTLS，不改变资源契约。

### 适配器

适配器是数据源的最小归属单元，不是每个功能一个：

```text
academic adapter
  timetable -> nju-academic:read
  exams     -> nju-academic:read
  grades    -> nju-academic:read

library adapter
  loans     -> nju-library:read

card adapter
  balance   -> nju-card:read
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
- **短 TTL。** data token 建议 60–120 秒；上游应在工具执行期间使用，不缓存 token。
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
- **跨用户共享缓存。** 降低取数成本，但会造成数据串线和隐私泄露。

## 实现状态

当前实现包含数据面路由、data token 验签、discovery、按用户隔离的短缓存、限流、
审计和 `academic` adapter。`academic` 的上游地址由管理员通过
`NOVA_ACADEMIC_BASE_URL` 配置，adapter 只访问该 origin 下的固定路径：
`/api/timetable`、`/api/exams`、`/api/grades`。

当前参数和错误路径测试覆盖：

- token audience、签名、过期、scope 过滤，以及 discovery 的会话/安装复检；
- 未声明参数、未注册 resource、安装撤销和会话失效；
- 缓存按用户、principal 隔离，参数进入缓存键（实现键还包含 resource 和 schema
  版本）；
- 数据读取审计不包含 payload 和凭据。
