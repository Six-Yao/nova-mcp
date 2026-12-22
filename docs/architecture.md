---
date: 2026-12-22
status: current
code:
  - src/core/api.ts
  - src/core/domain.ts
  - src/persistence/api.ts
  - src/persistence/storeTypes.ts
  - src/auth/api.ts
  - src/auth/box.ts
  - src/auth/boxConnection.ts
  - src/auth/fileDelivery.ts
  - src/oauth/api.ts
  - src/portal/api.ts
  - src/mcp/api.ts
  - src/data/api.ts
  - src/server/api.ts
  - src/index.ts
  - db/migrations/003_file_delivery.sql
---

# Architecture

## 是什么

Nova 是南京大学统一身份认证的 MCP 网关：把 CAS 登录、会话保活、OAuth 2.1、
Agent 会话和受管 MCP 代理封装成一个可部署服务，并让第三方 MCP 在不接触密码、
CASTGC 和门户 Cookie 的前提下，按用户授权访问南大身份、数据并交付 Box 文件。

本文件描述当前实现的结构。实现按五个面组织：

| 面 | 职责 |
| --- | --- |
| 身份面 | CAS 登录、NJU 会话、Agent 会话、OAuth 2.1、身份断言、Box 自动开通 |
| 受管 MCP 面 | 注册、安装、按 principal 隔离、`/mcp/<slug>` 代理与能力凭证转发 |
| 数据面 | 按用户取数、规范化资源、scope、缓存与审计 |
| 文件交付面 | Box 专用资料库、交付目录控制、单文件下载链接与到期清理 |
| 控制面 | 门户、控制台、CLI、开发者文档、审计 |

设计目标：

- Host 只配置一个 URL；用户浏览器完成登录和授权，配置里不出现密码或长期 token。
- 每个用户、每个 Host / OAuth 客户端独立授权，凭证不能跨 principal 冒充。
- 下游 MCP 永远拿不到 CASTGC、门户 Cookie、Nova access token；只拿到短期断言或
  数据/文件能力 token。
- 南大数据按需取用，不在断言或安装时预推送；数据 schema 由适配器/领域拥有，核心
  不维护全局数据本体。
- 文件正文只在子 MCP、Box 和本地 Agent 之间流动；Nova 只处理文件交付元数据。

## 边界与依赖

依赖边（源模块 → 允许 import 的模块）：

```text
index.ts    → 全部模块（只装配，不写业务）
server      → core, auth, oauth, portal, mcp, data
mcp         → core, auth, oauth
data        → core, persistence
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
| auth | `src/auth/` | `api.ts` | CAS、NJU 会话、Agent 会话、保活、Box 开通、文件交付控制面、受管 MCP 授权与断言 |
| oauth | `src/oauth/` | `api.ts` | OAuth 2.1、DCR、PKCE、code/token、refresh 轮换 |
| portal | `src/portal/` | `api.ts` | 浏览器登录、控制台、应用详情、接入文档、HTML 外壳 |
| mcp | `src/mcp/` | `api.ts` | MCP 工具、身份裁决、Streamable HTTP、受管代理 |
| data | `src/data/` | `api.ts` | 南大数据面：资源注册、适配器、规范化、缓存、审计 |
| server | `src/server/` | `api.ts` | HTTP 监听、路由、生命周期 |
| composition | `src/index.ts` | — | 只做装配和进程生命周期 |

`data` 需要的用户会话能力由组合根注入，不形成 `data → auth` 的源码依赖。跨模块只能
import 对方的 `api.ts`；`persistence` 是唯一出现 `pg` 和 SQL 的模块。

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
Agent ── 主 MCP ──► Nova ── 受管 MCP（可选浏览器提供者）
                      │
                      ├─ 工具结果含 novaBrowserLogin
                      ├─ 复检会话、安装与 scope
                      ├─ CASTGC 留在 Nova ─► CAS ─► 一次性 ST
                      ├─ 固定握手工具 ─► 同一子 MCP ─► 目标站点
                      └─ 同步结果 ─► 原工具调用 ─► Agent
```

Nova 只负责身份、安装与 scope 复检和 CAS 票据交接；浏览器、页面
交互和站点 Cookie 留在子 MCP。Nova 不运行浏览器，不接管画面，也不向任何下游交付
CASTGC。每次握手自动完成，结果直接回到原工具调用。完整契约见
[`browser-access.md`](./browser-access.md)。

### 文件交付

```text
用户登录 ──► CAS 成功后开通 Box 专用资料库与库级 token ──► 加密保存
子 MCP ── file token ──► Nova 文件控制面 ──► 目录级上传 / 单文件下载能力
子 MCP ── 文件正文 ─────────────────────────► Box ──► 本地 Agent
```

Nova 只保存 Box 资料库定位信息和加密后的库级 token，不保存密码、账号级 token 或
文件正文。交付目录固定为 `/nova-deliveries/<deliveryId>/`，上传和下载链接都只覆盖
本次交付。后台清理删除交付目录，失败按租约重试。完整契约见
[`file-delivery.md`](./file-delivery.md)。

## 关键决策

- **一个模块一个 `api.ts`。** 公开粗粒度能力，不暴露 repository、SQL builder 或页面
  片段。跨模块能力先判断调用方是否真的需要这个动词。
- **契约注入打断环。** `auth` 和 `oauth` 互不 import：`OAuthGrantAdmin` 和
  `SessionLookup` 定义在 `core/contracts.ts`，由组合根注入。数据面通过
  `NjuSessionAccess` 获取用户会话，不 import CAS 内部。
- **持久化封装。** SQL、迁移和事务都留在 `persistence`；应用模块只拿 `Store`
  聚合端口。
- **身份只来自凭据。** 不从工具参数、User-Agent、client name 推断人。
- **受管 MCP 只代理身份与能力凭证。** 上游拿到短期身份断言，以及按安装范围签发的
  data token 或 file token；数据与文件正文分别走各自控制面，不进入代理响应。
- **文件正文不经过 Nova。** Nova 只处理目录、上传链接、下载链接和清理，避免把
  文件带宽、缓存和泄露责任带回网关。
- **数据面是拉取，不是推送。** 课表等数据动态变化，按需取数比安装时快照可靠。
- **浏览器能力属于提供者。** Nova 只识别标准登录请求，并向持有相应 scope 的受管
  MCP 交付绑定精确 service 的一次性票据；第三方或用户魔改的浏览器实现复用同一
  契约，不需要修改 Nova 本体。
- **数据 schema 归适配器。** 核心只认 namespace、resource、scope 和薄信封；每个
  适配器拥有自己的领域字段和版本。
- **scope 按能力域。** 数据 scope 按域覆盖（例如 `nju-academic:read`）；文件交付
  使用独立能力 scope `nova-file:deliver`。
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
- 不在 Nova 中转、缓存或保存 Box 文件正文，也不保存 Box 账号级 token。
- 不让 `data` 变成万能模块；数据源差异留在 adapter。
