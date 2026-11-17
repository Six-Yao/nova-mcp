# Nova 不变量

这些规则是安全和数据一致性的底线。改代码前先确认没有破坏它们；如果必须改变，先写新迁移
或明确的版本化迁移，不要偷偷改历史行为。

## 密钥与持久化

1. `NOVA_MASTER_KEY` 不可替换。HKDF 从它派生令牌哈希密钥、IP 哈希密钥、Cookie 签名密钥
   和 Ed25519 种子。换 key = CASTGC 解不开、所有 token/session 哈希失效、断言签名变化。
2. 数据库只存哈希或密文：
   - OAuth access/refresh token、Agent session、登录 state：keyed HMAC；
   - CASTGC：AES-256-GCM 信封，AAD 绑定 session id；
   - 门户 Cookie：HMAC 签名，不是明文用户 id。
3. 原始 token 只在签发响应中出现一次。日志、HTML、错误信息都不能输出它。
4. `.env`、master key、数据库连接串不进入代码、日志或提交。

## 会话

1. 每个用户最多一个 `active` 的 NJU 会话。重复登录会 supersede 旧会话；并发登录由数据库
   约束/事务保证只有一个赢家。
2. Agent 会话必须通过一次性 state 绑定到用户；state 只有 10 分钟且只能消费一次。
3. `Mcp-Session-Id` 是 Nova 自己的 `agent_sessions` 行，不是 SDK 的协议会话。SDK transport
   使用 `sessionIdGenerator: undefined`。
4. 门户 Cookie 只证明浏览器登录态，不能访问 `/mcp`。
5. 受管 MCP 的访问必须同时满足：有效身份、active 南大会话、未撤销的 principal 安装、
   身份属性要求。代理每个请求都重新检查，卸载立即生效。
6. 受管 MCP 安装按 principal 隔离：Agent 用 `nova.agents.id`，OAuth 客户端用
   `client_id`；不能跨 principal 共享或冒充。

## OAuth

1. 授权码一次性，PKCE S256，redirect URI 必须精确匹配注册值。
2. refresh token 严格轮换：旧值在 `for update` 事务中吊销；重放旧值失败。
3. 每个 access token 校验都要求用户仍有活跃 NJU 会话；CAS 失效后 refresh 不能无限续命。
4. 退出登录会吊销该用户所有 OAuth token 和 Agent 绑定，并清 NJU 会话。

## 受管 MCP

1. 只有 `published` 的注册项会出现在目录并被代理；上游 URL 只在服务端使用。
2. `/mcp/<slug>` 只把短期断言和协议头转发给上游；客户端 Authorization、Cookie、
   `Mcp-Session-Id` 必须剥离。
3. 上游 `Mcp-Session-Id` 用 AES-256-GCM 封存，AAD 绑定 `managed_mcp_sessions.id`；
   原始值不能写日志或返回浏览器。
4. 断言只包含 `sub`、`nju_sub`、`scope`、`agent_id` 等必要 claims，不包含姓名、CASTGC、
   Cookie 或原始 token。
5. 卸载软撤销安装并删除该用户在该 MCP 上属于这个 principal 的代理会话；OAuth client_id
   是全局的，删除条件必须带 `user_id`。已经签发的短期断言只能等过期，不能被网关召回。

## 数据库

1. `nova` 和 `people` schema 由空库基线 `db/migrations/001_init.sql` 建立；已应用基线的
   SHA-256 被 `nova.schema_migrations` 记录，禁止修改。
2. 新迁移只能追加。删表/删列/删数据要先备份并明确确认。历史 `002`–`011` 旧链已删除；
   现在的 `002_managed_mcp.sql` 是新的受管 MCP 迁移。旧库没有原地升级路径，只能重建。
3. 后台保活使用 `FOR UPDATE SKIP LOCKED` 和 lease；多副本不能重复处理同一会话。
4. 持久身份链是 `users 1:n agents 1:n agent_sessions`。`agent_sessions.agent_id` 可以为空
   （尚未绑定/旧连接）；`events.agent_id` 记录持久 Agent，`agent_session_id` 只记录连接。
5. `nova` 的用户级查询必须显式带 `userId`；跨用户查询只允许出现在明确的后台任务中。
6. `people` 只能通过 `v_self_*` security-barrier 视图读取：网关在事务里 `SET LOCAL ROLE`
   到由 person UUID 派生并校验的 `u_<32 hex>`，`app_user` 没有基表权限；不得把不可信
   输入拼进 SQL。
7. 网关不直接读 `people` 基表；读取 self 视图前必须先确认 `principal_for_person` 返回
   的角色与派生值一致，没有映射/被禁用/inactive 时失败关闭，不退回共享账号或空查询。
   当前只有一个 `Store.readSelfPerson` 读取入口，MCP 尚未暴露资料读取工具。

## MCP / HTTP

1. `/mcp` 只接受 OAuth access token 或 `?session=1` 的 Agent 会话；静态 bearer 已移除。
2. OAuth 请求会丢弃同时出现的 `Mcp-Session-Id`，防止一个用户挂到另一个用户的会话上。
3. 门户表单检查 `Origin` / `Sec-Fetch-Site`；跨站 POST 必须拒绝。
4. HTML 输出必须经过 `escapeHtml`；CSP、`nosniff`、`DENY` 等安全头由 `core/http.ts` 统一设置。

## 变更检查清单

- [ ] `npm run arch:check`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] 涉及数据库/并发/OAuth 时跑 `npm run test:integration`（需要一次性 PostgreSQL）
- [ ] 没有修改已应用的迁移
- [ ] 没有把 token、密码、CASTGC 或 `.env` 内容写进日志/测试快照
