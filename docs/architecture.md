---
date: 2026-12-09
status: current
code:
  - src/core/api.ts
  - src/persistence/api.ts
  - src/auth/api.ts
  - src/oauth/api.ts
  - src/portal/api.ts
  - src/mcp/api.ts
  - src/data/api.ts
  - src/browser/api.ts
  - src/server/api.ts
  - src/index.ts
  - browser-service/src/main.ts
---

# Architecture

## 是什么

Nova 是南京大学统一身份认证的 MCP 网关：把 CAS 登录、会话保活、OAuth 2.1、
Agent 会话和受管 MCP 代理封装成一个可部署服务，并让第三方 MCP 在不接触密码、
CASTGC 和门户 Cookie 的前提下，按用户授权访问南大身份与数据。

本文件描述当前实现的结构。实现按五个面组织：

| 面 | 职责 |
| --- | --- |
| 身份面 | CAS 登录、NJU 会话、Agent 会话、OAuth 2.1、身份断言 |
| 受管 MCP 面 | 注册、安装、按 principal 隔离、`/mcp/<slug>` 代理 |
| 数据面 | 按用户取数、规范化资源、scope、缓存与审计 |
| 高风险浏览器面 | 专用 Browser MCP 的短期 token、受限动作、会话回收与审计 |
| 控制面 | 门户、控制台、CLI、开发者文档、审计 |

设计目标：

- Host 只配置一个 URL；用户浏览器完成登录和授权，配置里不出现密码或长期 token。
- 每个用户、每个 Host / OAuth 客户端独立授权，凭证不能跨 principal 冒充。
- 下游 MCP 永远拿不到 CASTGC、门户 Cookie、Nova access token；只拿到短期断言或
  数据面 token。
- 南大数据按需取用，不在断言或安装时预推送；数据 schema 由适配器/领域拥有，核心
  不维护全局数据本体。

## 边界与依赖

依赖边（源模块 → 允许 import 的模块）：

```text
index.ts    → 全部模块（只装配，不写业务）
server      → core, auth, oauth, portal, mcp, data, browser
mcp         → core, auth, oauth
data        → core, persistence
browser     → core
portal      → core, auth
oauth       → core, persistence, portal
auth        → core, persistence
persistence → core
core        → 无
```

| 模块 | 目录 | 公开入口 | 负责 |
| --- | --- | --- | --- |
| core | `src/core/` | `api.ts` | 领域词汇、配置、错误、日志、令牌、HTTP、密码学 |
| persistence | `src/persistence/` | `api.ts` | PostgreSQL、SQL、迁移、事务、端口 |
| auth | `src/auth/` | `api.ts` | CAS、NJU 会话、Agent 会话、保活、受管 MCP 授权与断言 |
| oauth | `src/oauth/` | `api.ts` | OAuth 2.1、DCR、PKCE、code/token、refresh 轮换 |
| portal | `src/portal/` | `api.ts` | 浏览器登录、控制台、应用详情、接入文档、HTML 外壳 |
| mcp | `src/mcp/` | `api.ts` | MCP 工具、身份裁决、Streamable HTTP、受管代理 |
| data | `src/data/` | `api.ts` | 南大数据面：资源注册、适配器、规范化、缓存、审计 |
| browser | `src/browser/` | `api.ts` | 浏览器 token、会话授权、动作策略、审计与回收 |
| server | `src/server/` | `api.ts` | HTTP 监听、路由、生命周期 |
| composition | `src/index.ts` | — | 只做装配和进程生命周期 |

`data` 需要的用户会话能力由组合根注入，不形成 `data → auth` 的源码依赖。跨模块只能
import 对方的 `api.ts`；`persistence` 是唯一出现 `pg` 和 SQL 的模块。

`browser` 通过 `BrowserSessionAccess` 与 `BrowserSessionControl` 和身份面解耦；
`mcp` 只依赖 `core` 中的 `BrowserTokenIssuer` 窄接口。Chromium 和 Playwright 位于
独立 `browser-service/`，不进入主应用进程，也不进入模块依赖图。

## 接口边界

### 身份入口

OAuth 和 Agent 会话是两条独立入口，不能互相冒充：

```text
Host ── /mcp + Bearer ──────────► OAuth 校验 ──► AuthContext
Host ── /mcp?session=1 + 会话 ─► Agent 会话 ──► AuthContext
```

门户 Cookie 只用于浏览器门户和 OAuth 授权页，不是 `/mcp` 凭证。

### 受管 MCP

```text
Host ── /mcp/<slug> ──► 安装/会话/属性检查 ──► 短期身份断言 ──► 上游 MCP
```

上游只收到断言和协议头；客户端 `Authorization`、Cookie、`Mcp-Session-Id` 必须剥离。
完整契约见 [`managed-mcp.md`](./managed-mcp.md)。

### 数据面

```text
上游 MCP ── data token ──► /nju/v1/resources/:namespace/:resource
                          ──► 验签、复检安装/会话/scope
                          ──► adapter 使用用户 active 会话取数
```

数据面只接受已注册 namespace 和受控参数；不接受任意 URL；缓存按用户隔离。完整契约
见 [`data-plane.md`](./data-plane.md)。

### 浏览器能力

```text
Browser MCP ── /nju/v1/browser/* + browser token ──► Nova browser 模块
                                                    ──► 私有 browser-service
                                                    ──► 临时 Chromium context
```

Nova 只用浏览器 token 中的用户、principal、MCP 和安装信息定位会话；每次创建或动作都
重新检查 active 南大会话、安装、MCP 状态和 scope。浏览器服务只监听私有网络，使用
独立服务凭据，不连接数据库。完整动作、origin、用户确认和回收契约见
[`browser-access.md`](./browser-access.md)。

## 关键决策

- **一个模块一个 `api.ts`。** 公开粗粒度能力，不暴露 repository、SQL builder 或页面
  片段。跨模块能力先判断调用方是否真的需要这个动词。
- **契约注入打断环。** `auth` 和 `oauth` 互不 import：`OAuthGrantAdmin` 和
  `SessionLookup` 定义在 `core/contracts.ts`，由组合根注入。数据面通过
  `NjuSessionAccess` 获取用户会话，不 import CAS 内部。
- **持久化封装。** SQL、迁移和事务都留在 `persistence`；应用模块只拿 `Store`
  聚合端口。
- **身份只来自凭据。** 不从工具参数、User-Agent、client name 推断人。
- **受管 MCP 是身份代理，不是数据通道。** 上游拿到的是短期断言；数据另走数据面。
- **数据面是拉取，不是推送。** 课表等数据动态变化，按需取数比安装时快照可靠。
- **数据 schema 归适配器。** 核心只认 namespace、resource、scope 和薄信封；每个
  适配器拥有自己的领域字段和版本。
- **Chromium 与主应用隔离。** 高内存、易崩溃的浏览器执行放在独立服务，主进程只做
  身份、策略和审计；浏览器服务不能读取 master key 或数据库。
- **浏览器能力只对专用 MCP 开放。** scope 是必要条件，配置的 slug 决定唯一获准的
  MCP；其他 MCP 即使声明同名 scope 也拿不到 browser token。
- **scope 按域。** 例如 `nju-academic:read` 覆盖课表、考试、成绩，避免按功能拆
  scope。
- **无全局单例。** 依赖显式传参、可实例化，只有组合根装配。

## 曾经否决的方案

- **单体模块或共享 `utils`。** 会让 HTTP、CAS、SQL、页面和适配器混在一起，破坏边界。
- **`auth` 与 `oauth` 直接互相 import。** 形成环，且把会话和授权服务器生命周期绑死。
- **把数据塞进身份断言。** JWT 体积、时效、隐私和 schema 耦合都不可控。
- **把 CASTGC 或门户 Cookie 转给上游 MCP。** 上游泄露即拥有用户全部校内权限。
- **在 Nova 里为每种数据注册一个 MCP 工具。** 工具表会变成数据本体表，第三方无法
  自助扩展。
- **建立全局 `Course` / `Grade` / `Exam` 统一模型。** 不同系统语义和版本节奏不一致。
- **开放通用 HTTP 代理给第三方。** 等于把浏览器能力和 SSRF 面交出去。
- **一次性重写身份面。** 身份面是稳定资产；数据面按契约独立接入。

## 非目标

- 不在核心维护全局数据本体或通用查询语言。
- 不向下游转发 CASTGC、门户 Cookie 或原始 token。
- 不让 `data` 变成万能模块；数据源差异留在 adapter。
