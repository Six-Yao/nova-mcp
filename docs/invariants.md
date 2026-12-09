---
date: 2026-12-09
status: current
code:
  - src/core/crypto.ts
  - src/core/config.ts
  - src/core/http.ts
  - src/auth/sessionService.ts
  - src/auth/sessionAccess.ts
  - src/oauth/service.ts
  - src/portal/cookie.ts
  - src/mcp/proxy.ts
  - src/mcp/invoker.ts
  - src/data/plane.ts
  - src/browser/service.ts
  - src/persistence/store.ts
  - src/server/http.ts
  - db/migrations/001_initial.sql
  - db/migrations/003_audit_details.sql
---

# Invariants

## 是什么

这些规则是 Nova 的安全与数据一致性底线。实现分支改代码前先确认没有破坏它们；如果
必须改变，先写清楚原因、影响面和迁移方案，并与开发者确认。

本文件是当前实现的安全契约。具体实现路径由 frontmatter 的 `code` 列出。

## 密钥与持久化

1. `NOVA_MASTER_KEY` 不可替换。HKDF 从它派生令牌哈希密钥、IP 哈希密钥、Cookie
   签名密钥和 Ed25519 种子。换 key = CASTGC 解不开、所有 token/session 哈希失效、
   断言签名变化。
2. 数据库只存哈希或密文：
   - OAuth access/refresh token、Agent session、登录 state：keyed HMAC；
   - CASTGC：AES-256-GCM 信封，AAD 绑定会话 id；
   - 门户 Cookie：用户标识先用 AES-256-GCM 加密，再对密文做 HMAC 签名；浏览器只
     持有不透明值。
3. 原始 token 只在签发响应中出现一次。日志、HTML、错误信息都不能输出它。
4. `.env`、master key、数据库连接串不进入代码、日志、文档或提交。
5. 新增持久化字段时先问：它是秘密、可逆标识还是公开状态？秘密和可逆标识按第 2 条
   处理，不因为“方便排障”而存明文。

## 会话

1. 每个用户最多一个 `active` 的 NJU 会话。重复登录会 supersede 旧会话；并发登录由
   数据库约束/事务保证只有一个赢家。
2. 浏览器登录 state 一次性且只有 10 分钟；Agent transport session 在绑定前只有
   10 分钟登录窗口，绑定后按配置延长。
3. `Mcp-Session-Id` 是 Nova 自己的会话标识，不是 MCP SDK 的协议会话；SDK/transport
   的内部会话 id 不能直接暴露给客户端。
4. 门户 Cookie 只证明浏览器登录态，不能访问 `/mcp`。
5. 受管 MCP 的访问必须同时满足：有效身份、active 南大会话、未撤销的 principal 安装、
   身份属性要求。代理每个请求都重新检查，卸载立即生效。
6. 受管 MCP 安装按 principal 隔离：Agent 用持久 Agent id，OAuth 客户端用
   `client_id`；不能跨 principal 共享或冒充。

## OAuth

1. 授权码一次性，PKCE S256，redirect URI 必须精确匹配注册值。
2. refresh token 严格轮换：旧值在事务中吊销；重放旧值失败。
3. 每个 access token 校验都要求用户仍有活跃 NJU 会话；CAS 失效后 refresh 不能无限
   续命。
4. 退出登录会吊销该用户所有 OAuth token 和 Agent 绑定，失效全部未兑换授权码，删除
   设备备注，清 NJU 会话与缓存，并软撤销全部受管 MCP 安装及其代理会话；重新授权后
   必须重新安装。
5. 单客户端撤销只作用于当前用户和指定 `client_id`；清理范围见
   [`oauth-grants.md`](./oauth-grants.md)。
6. scope 只能收窄，不能在 token、refresh 或断言签发时静默扩大。

## 受管 MCP

1. 只有 `published` 的注册项会出现在目录并被代理；上游 URL 只在服务端使用。
2. `/mcp/<slug>` 只把短期断言和协议头转发给上游；客户端 Authorization、Cookie、
   `Mcp-Session-Id` 必须剥离。
3. 上游 `Mcp-Session-Id` 用 AES-256-GCM 封存，AAD 绑定代理会话 id；原始值不能写
   日志或返回浏览器。
4. 断言只包含 `sub`、`nju_sub`、`scope`、`agent_id` 等必要 claims，不包含姓名、
   CASTGC、Cookie 或原始 token。
5. 卸载软撤销安装并删除该用户在该 MCP 上属于这个 principal 的代理会话；OAuth
   client_id 是全局的，删除条件必须带 `user_id`。已经签发的短期断言只能等过期，
   不能被网关召回。
6. 断言是身份凭证，不是数据载体。下游需要数据时走数据面，不要把课表、成绩等塞进
   claims。
7. 主 MCP 的目录、安装和通用路由工具只作用于当前请求的 principal；工具参数不能
   指定用户、principal、OAuth client 或上游地址。
8. 主 MCP 调用子 MCP 时，每次复检 active 南大会话、安装、scope 和身份属性，只发送
   新签发的短期断言与 data token；客户端 Authorization、Cookie、`Mcp-Session-Id`
   不转发给子 MCP。

## 数据面

1. 只有注册在 adapter registry 里的 `namespace` / `resource` 可访问；不接受任意 URL、
   任意 host 或调用方拼接的完整路径。
2. 数据 token 必须 audience-bound 到数据面（例如 `aud=nova-data`），不能当作 `/mcp`
   凭证使用；身份断言也不能直接当数据 token 复用。
3. 每次数据请求重新检查：用户仍有 active 南大会话、安装未撤销、scope 覆盖该
   resource。不能只信 token 内的快照。
4. 数据 token 只短时有效（建议 60–120 秒），按 principal 和 resource 限流。
5. 缓存只能按用户隔离，键至少包含 `user_id`、`principal`、`resource`、参数和版本；
   禁止跨用户命中。
6. 审计记录 resource、principal、耗时、结果大小和错误码；不记录数据正文、CASTGC、
   Cookie 或原始 token。
7. 适配器在 Nova 内部使用用户的 active 会话取数；CASTGC、门户 Cookie 和上游原始
   payload 不返回给下游。
8. 下游只获得实时访问授权，不获得长期保存授权；数据保留期限写进下游契约，卸载后
   下游应按契约删除缓存。

## 数据库

1. schema 由版本化迁移建立；已应用迁移的 SHA-256 由迁移表记录，禁止修改。
2. 新迁移只能追加。删表/删列/删数据要先备份并明确确认；旧库无法原地升级时，按明确
   的重建流程处理。
3. 后台保活使用 `FOR UPDATE SKIP LOCKED` 和 lease；多副本不能重复处理同一会话。
4. 持久身份链是 `users 1:n agents 1:n agent_sessions`；`agent_sessions.agent_id`
   可以为空（尚未绑定）；审计事件记录持久 Agent，连接 id 只标识 transport。
5. 用户级查询必须显式带 `userId`；跨用户查询只允许出现在明确的后台任务中。
6. 数据面的缓存/审计表和浏览器审计事件同样只能由 `persistence` 访问；适配器和
   `browser` 不 import `pg`，不拼 SQL。

## 浏览器能力

1. 只有 `NOVA_BROWSER_MCP_SLUG` 指向的已发布 MCP 可以获得 browser token；scope
   `nju-browser:interact` 是必要条件，不是唯一条件。
2. browser token 必须绑定 `aud=nova-browser`、用户、principal、MCP 和安装。用户
   和 principal 只来自 token；每次创建或动作都重新检查 active 南大会话、安装、MCP
   状态和 scope。
3. CASTGC 只从 Nova 主进程发送到私有 browser-service，不落盘、不写日志、不进入
   浏览器服务的响应、审计或 MCP 可见的数据。子 MCP 永远拿不到 CASTGC 或 Cookie。
4. 只接受声明式动作。页面 URL、重定向、子请求、弹窗和 WebSocket 都复检配置的
   origin；默认拒绝下载、文件上传、外部协议和 Service Worker 持久化。
5. 浏览器风险确认必须默认不勾选。OAuth 授权和 MCP 安装只有在用户主动确认后才能
   继续，不能用普通安装按钮、工具参数或 scope 存在替代。
6. 每个用户最多一个会话；最大寿命、空闲 TTL、心跳租约、动作数和响应大小都由
   Nova 与浏览器服务共同限制。退出登录、卸载、OAuth 撤销、Agent 会话结束或南大
   会话失效时，关联会话必须立即关闭。
7. 浏览器审计只记录动作类型、URL origin/path、网络 method/path/status、耗时、
   响应大小和错误码；不记录 Cookie、表单值、DOM 正文或原始响应头。
8. 首版只支持单 Nova 实例；多副本需要共享会话路由或粘性会话，否则会话会落到错误
   副本。

## MCP / HTTP

1. `/mcp` 只接受 OAuth access token 或 `?session=1` 的 Agent 会话；不接受静态 bearer。
2. OAuth 身份只来自 bearer token；受管代理只有在 `Mcp-Session-Id` 已绑定到同一用户、
   principal、MCP 和安装时才复用对应上游会话。
3. 门户表单检查 `Origin` / `Sec-Fetch-Site`；跨站 POST 必须拒绝。
4. HTML 输出必须经过 `escapeHtml`；CSP、`nosniff`、`DENY` 等安全头统一设置。
5. 对外错误使用公开错误形状，不泄露 SQL、堆栈、上游 URL 或秘密。
6. `/mcp` 和 `/mcp/<slug>` 缺失或失效凭据返回 HTTP 401，并带
   `WWW-Authenticate` 的资源元数据；不能用 HTTP 200 的 JSON-RPC 认证错误代替，
   否则 MCP 客户端不会触发 OAuth 重新授权。`initialize?session=1` 是 Agent 建连的
   无凭据例外。

## 曾经否决的方案

- 明文存 token、CASTGC 或门户 Cookie，换取排障便利。
- 把 CASTGC/门户 Cookie 转给上游 MCP，让上游自己取数。
- 把数据放进身份断言，减少一次回调。
- 跨用户共享数据缓存，降低取数成本。
- 开放通用 HTTP 代理，让下游自己拼 URL。
- 通过修改已应用迁移“修复”旧库，而不是追加迁移或重建。

## 实现分支检查清单

- [ ] `npm run arch:check`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] 涉及数据库/并发/OAuth 时跑 `npm run test:integration`（需要一次性 PostgreSQL）
- [ ] 没有修改已应用的迁移
- [ ] 没有把 token、密码、CASTGC 或 `.env` 内容写进日志/测试快照
- [ ] 新增/修改契约后同步更新 `docs/`，且没有把目标写成现状
