---
date: 2026-12-09
status: current
code:
  - src/browser/api.ts
  - src/browser/service.ts
  - src/browser/client.ts
  - src/browser/policy.ts
  - src/browser/types.ts
  - src/core/contracts.ts
  - src/core/config.ts
  - src/core/errors.ts
  - src/auth/sessionService.ts
  - src/mcp/proxy.ts
  - src/mcp/invoker.ts
  - src/portal/pages/dashboard.ts
  - src/portal/pages/auth.ts
  - src/portal/components.ts
  - src/server/http.ts
  - src/index.ts
  - browser-service/src/main.ts
  - browser-service/src/http.ts
  - browser-service/src/session.ts
  - browser-service/src/policy.ts
  - browser-service/src/playwright.ts
  - browser-service/src/temp.ts
  - browser-service/Dockerfile
  - compose.yaml
  - db/migrations/003_audit_details.sql
  - test/browserAccess.test.ts
  - test/browserService.test.ts
---

# Browser Access

## 是什么

浏览器能力为唯一获准的专用 Browser MCP 提供受控 Chromium 会话。子 MCP 通过 Nova
创建会话、导航、点击、填写、等待并读取最终 DOM；Nova 负责用户身份、CASTGC 注入、
origin 策略、动作审计、限流和会话回收。Chromium 运行在独立 Docker 服务中，不进入
主应用进程。

这个能力解决“页面必须执行 JS、接口无法稳定逆向”的场景。子 MCP 自己解析 DOM，或把
页面交给 AI 决定下一步；Nova 不返回业务 schema，也不维护页面 parser。

目标：

- 支持 `navigate`、`click`、`fill`、`press`、`wait` 和 `snapshot`；
- 返回最终 URL、标题、DOM、文本和可交互元素引用；
- 子 MCP 可以在同一会话内连续动作；
- 所有动作都经过服务端策略检查，并留下审计事件；
- 浏览器使用用户当前南大会话，但子 MCP 永远拿不到 CASTGC 或 Cookie。
- 用户启用或扩大浏览器能力时必须主动确认风险，并承担授权操作产生的后果。

非目标：

- 不把浏览器会话做成 data resource，也不返回稳定业务 DTO；
- 不向 MCP 返回 Cookie、`Set-Cookie`、上游原始响应头或任意请求正文；
- 初期不支持任意公网 URL；只允许配置过的南大 origin；
- 不开放 `page.evaluate()`、任意脚本、CDP 或文件系统访问；
- 不持久化浏览器 profile，不跨用户或跨 principal 复用上下文；
- 不替代已有稳定数据 adapter。

本文描述当前实现。浏览器能力默认关闭；启用时必须同时部署独立的
`browser-service` 和注册一个专用 Browser MCP。

## 契约

### 专用 MCP 与 scope

浏览器能力只对一个专用 Browser MCP 开放。管理员通过
`NOVA_BROWSER_MCP_SLUG` 指定唯一 MCP；其他 MCP 即使声明了同名 scope，也不能创建
浏览器会话。

scope 为 `nju-browser:interact`，表示：

- 可以以当前用户身份浏览已批准的南大页面；
- 可以点击、填写、按键和等待；
- 页面操作可能触发写请求，不能宣传为只读；
- 用户安装或重新授权时必须看到高风险说明。

scope 只授予能力上限。每次请求仍重新检查用户 active 南大会话、principal 安装、
MCP 状态、scope 和专用 MCP 身份。

### browser token

Nova 为 Browser MCP 的每个代理请求签发短期 browser token：

```json
{
  "aud": "nova-browser",
  "sub": "<nova user id>",
  "principal_kind": "agent",
  "principal_id": "<agent id>",
  "managed_mcp_id": "<managed mcp id>",
  "installation_id": "<installation id>",
  "scope": "nju-browser:interact",
  "exp": 1767225900
}
```

token 通过 `x-nova-browser-token` 注入专用 MCP 的上游请求，不复用
`nova-data` token。浏览器端点只接受 `aud=nova-browser` 的 token。

### 端点

```http
POST   /nju/v1/browser/sessions
POST   /nju/v1/browser/sessions/:id/actions
DELETE /nju/v1/browser/sessions/:id
Authorization: Bearer <browser token>
```

创建会话：

```json
{
  "mode": "nju"
}
```

返回：

```json
{
  "sessionId": "opaque-id",
  "expiresAt": "2026-12-09T10:15:00.000Z",
  "allowedOrigins": ["https://ehallapp.nju.edu.cn"]
}
```

`mode` 初期只支持 `nju`。服务端从配置生成 allowed origins，不接受调用方传 origin
列表。

### 动作

所有动作都走同一端点，使用声明式 payload：

```json
{
  "action": "navigate",
  "url": "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
  "wait": {
    "until": "selector",
    "selector": "#app",
    "timeoutMs": 15000
  }
}
```

| action | 参数 | 说明 |
| --- | --- | --- |
| `navigate` | `url`、可选 `wait` | 只允许配置 origin；重定向同样复检 |
| `click` | `ref` | 点击当前 snapshot 返回的元素引用 |
| `fill` | `ref`、`value` | 填写输入框；`value` 不写审计日志 |
| `press` | `key` | 发送 Enter、Tab、Escape 等按键 |
| `wait` | `wait` | 等待指定条件 |
| `snapshot` | `format` | 返回 `html`、`text` 或 `both` |

除 `snapshot` 外，动作返回最终 `url`、`title` 和本次动作的 `network` 列表；
`snapshot` 额外返回 DOM、文本和元素引用。动作载荷不接受脚本、CDP 或任意请求头。

`wait.until` 只支持 `domcontentloaded`、`load`、`networkidle` 和 `selector`。
禁止调用方传脚本。页面持续轮询或使用 WebSocket 时，应优先使用 selector 加超时。

每次 `snapshot` 返回：

```json
{
  "url": "https://ehallapp.nju.edu.cn/...",
  "title": "我的课表",
  "html": "<html>...</html>",
  "text": "我的课表 ...",
  "elements": [
    {
      "ref": "e12",
      "role": "button",
      "name": "查询",
      "tag": "button",
      "disabled": false
    }
  ],
  "truncated": false
}
```

`ref` 由浏览器服务为当前 DOM 生成。导航或下一次 snapshot 后旧 ref 失效，客户端必须
重新 snapshot。不要把 ref 当跨页面标识。

### 资源限制

- 每个用户同时最多一个浏览器会话；
- 会话最大寿命 15 分钟，空闲 3 分钟后回收；
- 每会话最多 100 个动作；
- 单次动作超时 30 秒；
- 单次 DOM snapshot 响应最多 4 MiB；
- 全局并发会话数由部署配置限制；
- 退出信号是优化，TTL、心跳和空闲回收始终生效。

### 用户知情与责任

浏览器能力是高风险管理能力，授权页必须单独展示风险确认，不能混在普通 scope 列表
里默认通过。用户必须主动勾选，默认不勾选；未确认时安装和 OAuth 授权都不能完成。
部署未启用浏览器能力时，服务端拒绝任何包含 `nju-browser:interact` 的安装，门户也
不提供可提交的安装表单。

确认文案至少说明：

> 该 MCP 可以以你的身份访问列出的站点，执行点击、填写和提交。操作可能修改学校系统
> 中的数据。由此产生的操作和后果由你承担。Nova 只执行你所授权的范围，不保证页面
> 内容、操作结果或第三方页面的安全性。

授权页还要展示：

- 允许访问的 origin 列表；
- 该 MCP 可能读取和提交的数据范围；
- 会话最长寿命和随时撤销入口；
- 审计会记录动作和网络请求，但不会替用户判断页面操作是否正确。

风险页列出的 origin 包含配置的业务站点和 CAS 认证站点；后者只用于建立南大会话。

用户可以随时卸载 MCP、撤销 OAuth 客户端或退出登录。撤销后，所有关联浏览器会话
立即关闭，不等待自然过期。用户责任与 Nova 的安全控制是两条独立边界：Nova 负责执行
授权和限制范围，不替用户承担其主动授权操作的结果。

### 会话与进程回收

回收必须是主动机制，不能依赖子 MCP 正常发退出信号：

1. `DELETE /sessions/:id` 立即中止正在执行的动作、关闭 browser context、删除
   Cookie/本地存储并释放进程。
2. 子 MCP transport 断开、Agent session 结束、MCP 卸载、scope 撤销、OAuth 客户端
   撤销、用户退出登录或南大会话失效时，Nova 按 user/principal/installation 关闭
   所有关联会话。
3. 浏览器服务按 15 秒周期扫描；超过空闲 TTL、最大寿命、最大动作数或心跳租约的
   会话立即关闭。
4. Nova 在会话存活期间发送短心跳；浏览器服务超过 90 秒没有收到动作或心跳时，
   视为控制面已失联并回收。
5. 一个 browser context 只属于一个用户会话。context 关闭后，对应 Chromium 子进程
   必须退出；没有活跃会话时不能保留空闲浏览器进程。
6. 浏览器服务启动时清理上次崩溃遗留的临时 profile、上下文和子进程；收到
   `SIGTERM` 时先停止接收新动作，再在宽限期内关闭全部 context。
7. 每次回收都记录原因，例如 `client_closed`、`idle_timeout`、`max_lifetime`、
   `action_timeout`、`max_actions`、`heartbeat_lost`、`uninstalled`、`logout`、
   `oauth_revoked`、`agent_session_ended`、`process_crash`、`shutdown`。
8. Nova 控制面发起的关闭写入持久审计；浏览器服务自身的空闲、心跳、寿命和进程
   回收写入结构化日志，日志包含原因、会话标识和动作数，不包含页面内容或凭据。

### 错误语义

| 错误码 | HTTP | 含义 |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | browser token 缺失或失效 |
| `SCOPE_REQUIRED` | 403 | 缺少 `nju-browser:interact` |
| `ACCESS_DENIED` | 403 | 安装、MCP 或南大会话失效 |
| `BROWSER_DISABLED` | 403 | 部署未启用浏览器能力 |
| `URL_NOT_ALLOWED` | 403 | URL 或重定向不在允许 origin |
| `BROWSER_SESSION_NOT_FOUND` | 404 | 会话不存在 |
| `BROWSER_SESSION_EXPIRED` | 410 | 会话已过期或已关闭 |
| `INVALID_ACTION` | 400 | 动作或参数不合法 |
| `ELEMENT_NOT_FOUND` | 400 | ref 不存在或已失效 |
| `WAIT_TIMEOUT` | 504 | 等待条件超时 |
| `RESPONSE_TOO_LARGE` | 413 | DOM snapshot 超过上限 |
| `RATE_LIMITED` | 429 | 超过动作或会话限额 |
| `BROWSER_UNAVAILABLE` | 502 | 浏览器服务不可用 |

## 安全与错误

1. 浏览器端点只接受 `aud=nova-browser` 的短期 token；用户和 principal 只来自
   token，不接受调用方指定用户、安装或 MCP。
2. 只有 `NOVA_BROWSER_MCP_SLUG` 指向的 MCP 可以使用该能力。scope 是必要条件，
   不是唯一条件。
3. 子 MCP 永远接触不到 CASTGC、Cookie、门户会话或上游 `Set-Cookie`。CASTGC 只在
   创建会话时从 Nova 主进程传给浏览器服务，仅用于临时 context 的内存 Cookie，
   不落盘、不写日志。
4. 浏览器服务只在私有 Docker 网络监听，不发布宿主机端口；Nova 使用独立服务令牌
   调用。浏览器服务不连接数据库，不读取 Nova master key。
5. 浏览器使用临时 context，不持久化 profile；会话结束、崩溃或超时后删除全部 Cookie
   和本地存储。
6. 只允许配置的南大 origin；页面子请求、重定向、弹窗和跨 origin 导航都要复检。
   默认拒绝下载、文件上传、`window.open`、外部协议和 Service Worker 持久化。
7. 页面 JS 可能绕过 MCP 主动发起写请求。因此这是高风险交互能力，不能宣称只读；
   用户授权页必须明确说明可能提交数据，并要求用户主动确认承担操作后果；不能默认
   勾选，也不能用普通安装按钮替代。
8. 审计记录用户、principal、MCP、动作类型、URL origin/path、网络请求的
   method/path/status、耗时、响应大小和错误码。`audit_events.details` 只保存这些
   结构化元数据；不要记录 Cookie、表单值、DOM 正文或原始响应头。
9. DOM 是不可信 HTML。MCP 如果把它渲染到自己的网页，必须自行清洗；Nova 不保证
   页面内容安全。
10. 多副本部署需要共享会话路由或粘性会话。首版只支持单 Nova 实例；否则会话可能
    落到错误副本。

### 模块与部署边界

| 部分 | 职责 |
| --- | --- |
| `src/browser/` | 鉴权、策略、会话编排、审计；不直接依赖 Chromium |
| `browser-service/` | Playwright/Chromium 执行、DOM snapshot、动作执行 |
| `src/auth/` | 提供当前用户 CASTGC 的窄契约，由组合根注入 |
| `src/mcp/` | 为专用 MCP 注入 `x-nova-browser-token` |
| `src/server/` | 浏览器 HTTP 路由 |
| `src/portal/` | 高风险授权说明和启用入口 |
| `src/persistence/` | 复用审计端口；首版不新增浏览器会话表 |

浏览器服务必须使用独立 Docker 镜像，基于固定版本的 Playwright/Chromium 基础镜像，
以非 root 用户运行，禁用 core dump，限制内存、PID 和共享内存，不挂载宿主机目录，
不暴露 Docker socket。支持 CPU CFS 配额的部署可以额外设置 CPU 上限；不支持 CFS 的
宿主不能声明硬 CPU 配额，但仍须保留内存和 PID 限制。

配置：

| 变量 | 说明 |
| --- | --- |
| `NOVA_BROWSER_ENABLED` | 默认 `false` |
| `NOVA_BROWSER_SERVICE_URL` | 例如 `http://browser:3000` |
| `NOVA_BROWSER_SERVICE_TOKEN` | Nova 到浏览器服务的内部令牌 |
| `NOVA_BROWSER_MCP_SLUG` | 唯一获准的 Browser MCP slug |
| `NOVA_BROWSER_ALLOWED_ORIGINS` | 逗号分隔的南大 origin |
| `NOVA_BROWSER_TOKEN_TTL_SECONDS` | browser token 有效期，默认 90 秒 |
| `NOVA_BROWSER_SESSION_TTL_SECONDS` | 默认 900 |
| `NOVA_BROWSER_IDLE_TTL_SECONDS` | 默认 180 |
| `NOVA_BROWSER_HEARTBEAT_SECONDS` | 默认 30，最大 60 |
| `NOVA_BROWSER_REAPER_INTERVAL_MS` | 默认 15000 |
| `NOVA_BROWSER_MAX_ACTIONS` | 默认 100 |
| `NOVA_BROWSER_MAX_RESPONSE_BYTES` | 默认 4 MiB |
| `NOVA_BROWSER_MAX_CONCURRENT_SESSIONS` | 默认 8 |

浏览器服务自身还读取 `BROWSER_LISTEN_HOST`、`BROWSER_PORT`、
`BROWSER_SERVICE_TOKEN`、`BROWSER_MAX_CONCURRENT_SESSIONS`、
`BROWSER_REAPER_INTERVAL_MS` 和 `BROWSER_TMP_DIR`。

### 部署与验证

主应用和浏览器服务使用独立镜像。compose 的 `browser` 服务挂在 `browser` profile
下，不发布宿主机端口，并加入独立的 `browser` 网络而不是数据库网络；启用时使用
`docker compose --profile browser up -d`。`scripts/deploy-docker.sh` 会读取
`.env` 中的 `NOVA_BROWSER_ENABLED` 并自动带上该 profile。
`browser-service` 只读取自己的服务令牌、监听地址和并发上限，不读取 Nova 的数据库
连接或 master key。浏览器服务默认使用 `/tmp/nova-browser` 存放临时 profile，可用
`BROWSER_TMP_DIR` 覆盖；启动时清空该目录，退出时再次清理。

验证覆盖 token audience、专用 MCP、安装/作用域复检、origin 拒绝、动作白名单、
响应大小、空闲/心跳/寿命回收、撤销联动和浏览器服务私有令牌。需要真实 Chromium、
真实南大会话或生产网络的行为不在单元测试范围内。

## 曾经否决的方案

- **把 CASTGC 或 Cookie 交给子 MCP。** 等于把完整校园身份交给第三方。
- **把浏览器能力注册成 data resource。** 页面没有稳定 schema，会污染数据面契约。
- **给 MCP 通用 CDP 或 `evaluate`。** 等于在用户会话里执行任意代码。
- **允许任意公网 URL。** 会变成 SSRF、滥用代理和费用放大器。
- **复用用户主浏览器 profile。** 会暴露用户在其它网站的登录态。
- **只靠退出信号清理会话。** MCP 崩溃或断线时会留下长期浏览器进程。
- **把 Chromium 塞进主应用镜像。** 资源隔离、崩溃恢复和最小权限都更差。
- **把浏览器页面直接嵌进 Nova 门户。** 页面脚本会进入 Nova origin，破坏 CSP 和
  同源边界。
