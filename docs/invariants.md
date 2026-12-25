---
date: 2026-12-25
status: current
code:
  - src/core/crypto.ts
  - src/core/config.ts
  - src/core/browserLogin.ts
  - src/core/domain.ts
  - src/core/http.ts
  - src/auth/cas.ts
  - src/auth/sessionService.ts
  - src/auth/sessionAccess.ts
  - src/auth/box.ts
  - src/auth/boxConnection.ts
  - src/auth/fileDelivery.ts
  - src/oauth/service.ts
  - src/portal/cookie.ts
  - src/mcp/browserLogin.ts
  - src/mcp/proxy.ts
  - src/mcp/invoker.ts
  - src/mcp/tools.ts
  - src/data/plane.ts
  - src/persistence/store.ts
  - src/persistence/storeTypes.ts
  - src/server/http.ts
  - db/migrations/001_initial.sql
  - db/migrations/003_file_delivery.sql
---

# Invariants

## 是什么

这些规则是 Nova 的安全与数据一致性底线。实现分支改代码前先确认没有破坏它们；如果
必须改变，先写清楚原因、影响面和迁移方案，并与开发者确认。

本文件是当前实现的安全契约。具体实现路径由 frontmatter 的 `code` 列出。

## 密钥与持久化

1. `NOVA_MASTER_KEY` 不可替换。HKDF 从它派生令牌哈希密钥、IP 哈希密钥、Cookie
   签名密钥、CASTGC/Box 加密密钥和 Ed25519 种子。换 key = CASTGC 和 Box 库级 token
   解不开、所有 token/session 哈希失效、断言签名变化。
2. 数据库只存哈希或密文：
   - OAuth access/refresh token、Agent session、登录 state：keyed HMAC；
   - CASTGC：AES-256-GCM 信封，AAD 绑定会话 id；
   - Box 库级 token：独立派生密钥的 AES-256-GCM 信封，AAD 绑定用户和资料库 id；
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
4. 门户 Cookie 只证明浏览器登录态，不能访问 `/mcp`、数据面或文件控制面。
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
7. 对外 OAuth metadata 的 `scopes_supported` 同时包含已注册数据 scope 和
   `nova-file:deliver`；scope 只是授权上限，不能替代安装和逐请求复检。

## 受管 MCP

1. 只有 `published` 的注册项会出现在目录并被代理；上游 URL 只在服务端使用。
2. `/mcp/<slug>` 只把短期断言、协议头以及按安装范围签发的 data token / file token
   转发给上游；客户端 Authorization、Cookie、`Mcp-Session-Id` 必须剥离。
3. 上游 `Mcp-Session-Id` 用 AES-256-GCM 封存，AAD 绑定代理会话 id；原始值不能写
   日志或返回浏览器。
4. 断言只包含 `sub`、`nju_sub`、`scope`、`agent_id` 等必要 claims，不包含姓名、
   CASTGC、Cookie 或原始 token。
5. 卸载软撤销安装并删除该用户在该 MCP 上属于这个 principal 的代理会话；OAuth
   client_id 是全局的，删除条件必须带 `user_id`。已经签发的短期断言只能等过期，
   不能被网关召回。
6. 断言是身份凭证，不是数据或文件载体。下游需要数据时走数据面，需要交付文件时走
   文件控制面，不要把课表、成绩或文件内容塞进 claims。
7. 主 MCP 的目录、安装和通用路由工具只作用于当前请求的 principal；工具参数不能
   指定用户、principal、OAuth client 或上游地址。
8. 主 MCP 调用子 MCP 时，每次复检 active 南大会话、安装、scope 和身份属性，只发送
   新签发的短期断言与 data token；安装 scope 包含文件能力时同时发送
   `X-Nova-File-Token`。客户端 Authorization、Cookie、`Mcp-Session-Id` 不转发给
   子 MCP。

## 浏览器能力

1. CASTGC 只留在 Nova 进程内用于 CAS 交互；不进入断言、MCP 参数、数据库、日志、
   门户或任何子 MCP。
2. 只有受管 MCP 的工具结果返回合法 `novaBrowserLogin` 标记时，Nova 才启动登录
   代理；该标记只在主 MCP 的通用调用路径生效。Agent 不能直接调用握手工具，也不能
   把标记当作授权凭证。
3. 浏览器登录要求受管 MCP 已发布、已安装且允许并有安装 scope
   `nova-browser:interact`，OAuth 客户端已授权该 scope，身份属性满足，用户存在
   active 南大会话；含该 scope 的安装必须先取得用户同意：控制台表单勾选，或 Agent 在
   对话中说明风险后带 `userApproved` 重新调用 `nova_install_mcp`。
4. 安装是对浏览器 MCP 的一次性高风险委托。运行时不再逐次确认，Nova 不保存待批准请求
   或批准缓存；只有同一用户、principal、MCP、`sessionId` 和精确 `serviceUrl` 的并发
   握手可以合并。
5. 每次自动握手都由 Nova 重新复检安装、授权与南大会话，用 CASTGC 为精确
   `serviceUrl` 申请
   一次性 service ticket，只在内存中通过同一受管 MCP 的
   `nova_browser_login_handoff` 交付。ticket 不落库、不写日志、不进审计，也不返回
   Agent。最终状态同步放回原 `nova_call_mcp_tool` 结果，不存在登录状态查询工具。
6. `serviceUrl` 只接受绝对 HTTPS，不含 userinfo、fragment 或已有 ticket，并拒绝
   回环、私网、链路本地和保留地址字面量。提供者必须执行 DNS、重定向与网络策略，
   并匹配当前会话的待登录 `serviceUrl`；对 Nova 签发的 `loginUrl` 不再做全等或
   编码比较，直接导航。仍停留 CAS 时返回 `requires_human`。
7. 浏览器、Chromium、页面内容与站点 Cookie 由提供者管理。提供者必须按 `sub` 和
   `agent_id` 隔离 context，禁止共享 Cookie 或 localStorage，禁止向 Agent 返回原始
   DOM、Cookie、密码或 ticket；页面内容始终是不可信数据。
8. 退出登录、南大会话失效、卸载、OAuth 或 principal 撤销后，下一次握手必须在常规
   授权复检处被拒绝；已签发 ticket 仍受 CAS 单次与 service 绑定约束，已建立的站点
   Cookie 由提供者按会话 TTL 和撤销策略销毁。
9. Nova 门户不运行或接管浏览器，不显示截图、页面正文或输入字段，也不提供浏览器
   登录确认页。浏览器能力的高风险确认只在安装时进行。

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

## 文件交付

1. 登录密码只在本次登录请求中用于 CAS 和 Box 开通；Box 账号级 token 只在本次请求
   内存中存在。二者不落库、不写日志、不进入审计。Box 开通失败不阻断 CAS 登录；
   后续开通失败不能清除已经保存且仍可用的库级 token。
2. Box 库级 token 使用独立派生密钥加密，AAD 绑定用户和资料库 id；资料库 id 是定位
   标识，不是凭据。库级 token 只出现在 Nova 调用 Box 的请求中，不向子 MCP、本地
   Agent、门户或浏览器暴露。
3. file token 必须 `aud=nova-file`，固定 5 分钟有效，`scope` 只含
   `nova-file:deliver`，并绑定用户、principal、安装和 MCP；它不能访问 `/mcp` 或
   数据面。
4. 每次文件控制面请求都复检 file token、用户 active 南大会话、principal、未撤销
   安装、scope、MCP 发布状态和 Box 连接。卸载、退出登录或 Box token 失效后，新请求
   立即失败。
5. 交付目录固定为 `/nova-deliveries/<deliveryId>/`；请求中的文件名只作展示名，经
   NFC 规范化和清洗后写入交付记录。Nova 不检查上传是否完成，也不校验文件是否存在、
   大小或摘要；它只保存元数据并把 Box 的结果映射为公开错误，不接受文件流、multipart、
   base64 或任意 URL。
6. 只有安装 scope 包含 `nova-file:deliver` 时才向受管 MCP 转发
   `X-Nova-File-Token`。file token 不写日志、不进入目录结果，也不交给浏览器。
7. 到期或显式删除通过租约清理 Box 目录；清理结果写入必须确认租约归属，失败保留
   待清理状态并重试；Box 返回目录不存在时按清理完成处理。
8. 文件交付日志只记录 requestId、deliveryId、用户、principal、MCP、状态和错误码；
   不记录文件名原文、文件内容、Box 上游正文、Box 凭据或下载链接。退出登录删除已保存
   的 Box 连接；已经签发的下载链接只能等待过期或由 Box 撤销。

## 数据库

1. schema 由版本化迁移建立；已应用迁移的 SHA-256 由迁移表记录，禁止修改。
2. 新迁移只能追加。删表/删列/删数据要先备份并明确确认；旧库无法原地升级时，按明确
   的重建流程处理。
3. 后台保活和文件目录清理使用 `FOR UPDATE SKIP LOCKED` 与 lease；多副本不能重复
   处理同一会话或同一交付。
4. 持久身份链是 `users 1:n agents 1:n agent_sessions`；`agent_sessions.agent_id`
   可以为空（尚未绑定）；审计事件记录持久 Agent，连接 id 只标识 transport。
5. 用户级查询必须显式带 `userId`；跨用户查询只允许出现在明确的后台任务中。
6. 数据面的缓存/审计表同样只能由 `persistence` 访问；适配器不 import `pg`，不拼 SQL。
7. Box 连接和文件交付记录只能由 `persistence` 访问；清理状态更新必须带租约归属条件。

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
7. `/nova/v1/file-deliveries` 只接受 `Authorization: Bearer <file token>`；Cookie、
   `Mcp-Session-Id` 或查询参数不能替代。无论 `Accept` 是什么，`/nova/` 错误都返回
   JSON，不能落入 HTML 错误页。
8. 文件控制面需要请求体时只接受 JSON 元数据；非 JSON 返回 415，JSON 格式或字段
   错误返回 400，超过请求体上限返回 413，不解析 multipart 或文件流。

## 曾经否决的方案

- 明文存 token、CASTGC 或门户 Cookie，换取排障便利。
- 把 CASTGC/门户 Cookie 转给上游 MCP，让上游自己取数。
- 把数据放进身份断言，减少一次回调。
- 跨用户共享数据缓存，降低取数成本。
- 开放通用 HTTP 代理，让下游自己拼 URL。
- 把目标网页 iframe 进 Nova 门户，或让 Agent 传入 Cookie、CASTGC、脚本和任意请求头。
- 在 Nova 中转、缓存或保存 Box 文件正文，或持久化 Box 密码/账号级 token。
- 把 file token 当作 MCP/数据 token，或向子 MCP 下发 Box 库级 token。
- 通过修改已应用迁移“修复”旧库，而不是追加迁移或重建。

## 实现分支检查清单

- [ ] `npm run arch:check`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] 涉及数据库/并发/OAuth 时跑 `npm run test:integration`（需要一次性 PostgreSQL）
- [ ] 没有修改已应用的迁移
- [ ] 没有把 token、密码、CASTGC、Box 凭据、下载链接或 `.env` 内容写进日志/测试快照
- [ ] 新增/修改契约后同步更新 `docs/`，且没有把目标写成现状
