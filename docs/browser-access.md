---
date: 2026-12-25
status: current
code:
  - src/core/browserLogin.ts
  - src/core/config.ts
  - src/core/domain.ts
  - src/auth/sessionService.ts
  - src/mcp/browserLogin.ts
  - src/mcp/tools.ts
  - src/mcp/proxy.ts
  - src/portal/pages/auth.ts
  - src/portal/pages/dashboard.ts
  - src/server/http.ts
  - src/index.ts
  - test/browserLogin.test.ts
  - test/httpServer.test.ts
  - test/portalPages.test.ts
  - test/proxy.test.ts
---

# Browser Access

## 是什么

浏览器能力让任意受管 MCP 自带浏览器提供者，并在不接触用户长期凭据的前提下，复用
Nova 已建立的南京大学登录态。Agent 通过主 MCP 使用浏览器：发现页面、观察页面、
执行动作，遇到南京大学 CAS 登录时由 Nova 自动完成一次性登录握手。

职责边界只有两条：

- Nova 保存和复检身份授权，使用 CASTGC 向 CAS 申请绑定精确 `serviceUrl` 的一次性
  ticket，并把握手结果同步还给 Agent。
- 子 MCP 负责浏览器、页面交互、站点 Cookie 和需要人工处理时的判断。浏览器实现可以
  是 Nova 自带示例，也可以是第三方或用户魔改的 MCP。

安装浏览器 MCP 时一次性确认该能力的高风险委托：用户在控制台安装表单勾选，或用户在
对话中同意后由 Agent 代为安装。安装有效期间，每次网站登录都自动完成，不再逐次弹出
门户确认页，也不要求 Agent 轮询登录状态。

完整调用链：

```text
Agent ─► nova_call_mcp_tool ─► 受管浏览器 MCP ─► 页面遇到 CAS
                                      │
                                      └─ 返回 novaBrowserLogin 标记
                                                    │
Nova 复检会话、安装、scope、身份属性 ────────────────┘
  │
  ├─ CASTGC 留在 Nova ─► CAS ─► 一次性 ST（绑定精确 serviceUrl）
  ├─ 调用同一 MCP 的 nova_browser_login_handoff
  └─ 把 completed 或 requires_human 作为原工具调用的结果返回
```

## 契约

### 注册与授权

- 浏览器提供者按普通受管 MCP 注册，不向 Nova 写入 headless URL、token 或磁盘目录。
  `allowedScopes` 必须包含 `nova-browser:interact`，安装 scope 也必须包含它。
- 浏览器 scope 属于高信任委托。确认点在安装：控制台安装表单要求勾选风险说明；
  Agent 通过 `nova_install_mcp` 安装时，先拿到 `needs_user_approval`，由 Agent 在
  对话中说明风险并取得用户同意后，带 `userApproved` 重新调用。OAuth 授权页不单独
  确认浏览器风险，授权范围本身不授予任何 MCP 的浏览器能力。
- 安装按用户和 principal 隔离。每次握手前重新检查用户存在、active 南大会话、
  `published` 状态、未撤销安装、安装 scope、OAuth token 覆盖范围和身份属性。

### 登录标记

子 MCP 遇到南京大学 CAS 登录且无法自行完成时，在原工具结果的 `structuredContent`
中返回：

```json
{
  "novaBrowserLogin": {
    "version": 1,
    "sessionId": "provider-session-id",
    "serviceUrl": "https://target.example/cas/callback?next=%2Fhome"
  }
}
```

- 标记只在主 MCP 的 `nova_call_mcp_tool` 路径被拦截。Nova 校验结构、浏览器会话
  标识和 `serviceUrl`，不把标记或原始提供者文本返回 Agent。
- 标记不是授权凭证。Nova 始终以调用方凭据形成的 `AuthContext` 为准，不接受标记
  指定用户、principal、安装或 MCP。
- 标记缺失、格式错误、出现在错误结果中或 `serviceUrl` 不合规时，调用失败并返回
  `INVALID_INPUT`。浏览器能力关闭时返回同类错误，不继续调用握手工具。

### 自动握手

1. Nova 读取 `slug` 对应的已发布 MCP，并用当前身份完成浏览器授权复检。
2. 同一 Nova 进程按用户、principal、MCP、`sessionId` 和原始 `serviceUrl` 合并同时
   进行的相同握手；合并只存在于这次网络调用的生命周期，不保存批准记录，也不跨调用
   复用。
3. Nova 重新构造该 principal 的当前上下文，再次复检安装、授权和南大会话，使用
   CASTGC 向 CAS 申请绑定精确 `serviceUrl` 的一次性 ticket。
4. Nova 通过同一个受管 MCP 调用隐藏工具 `nova_browser_login_handoff`，传入
   `sessionId`、`serviceUrl` 和 `loginUrl`。调用完成后立即清空本地 ticket 引用。
5. Nova 把握手结果作为原 `nova_call_mcp_tool` 的结果同步返回：
   - `completed`：浏览器登录已交给该 MCP，Agent 继续原页面操作。
   - `requires_human`：附带经过脱敏的 `reason`，Agent 向用户说明仍需本人处理的步骤。

成功示例：

```json
{
  "status": "completed",
  "mcp": "browser"
}
```

需要人工处理时：

```json
{
  "status": "requires_human",
  "mcp": "browser",
  "reason": "目标页面仍包含需要本人处理的敏感字段。"
}
```

Nova 不提供 `nova_browser_login_status`，也不产生 `pending_approval` 或批准链接。
Agent 不需要保存请求 ID，更不需要在批准后重新查询结果。

### 握手工具限制

- `nova_list_mcp_tools` 继续隐藏 `nova_browser_login_handoff`。
- Agent 直接经 `nova_call_mcp_tool` 或 `/mcp/<slug>` 调用该工具会被拒绝并返回
  `ACCESS_DENIED`。
- 握手工具必须验证会话归属和待登录 `serviceUrl`，并在同一浏览器 context 内打开
  Nova 签发的 `loginUrl`。提供者不要求 `loginUrl` 与 `serviceUrl` 全等或编码一致，
  也不能在完成后再暴露 ticket，或接受另一个浏览器会话、另一个 `serviceUrl` 的握手。

### 生命周期与撤销

- 退出登录、南大会话失效、卸载、OAuth 客户端撤销或 principal 变化后，下一次登录
  握手会在常规授权复检处失败；Nova 没有独立的批准缓存需要清理。
- 已经交给提供者的 ticket 仍受 CAS 单次使用和 service 绑定约束。已经由目标网站
  建立的 Cookie 或会话由提供者按其会话 TTL 与撤销策略销毁。
- 受管 MCP 安装和 OAuth 授权的撤销立即阻止新的握手；它不能追回提供者已经完成的
  站点登录。

## 部署与私网边界

Nova 不定义浏览器容器，也不共享数据库网络。浏览器 MCP 作为独立服务运行，只通过
专用私网向 Nova 提供 MCP 端点。参考实现 `nova-headless` 创建 `nova-browser` 网络且
不发布端口，Nova 的 `app` 容器接入该网络后按注册的 `upstreamUrl` 调用它。

生产环境由受管 MCP 注册表决定上游地址；Nova 不需要额外配置 headless URL 或共享
秘密。浏览器容器需要能读取 Nova 的公开 JWKS 来验证短期身份断言，但不需要连接 Nova
数据库，也不接收 CASTGC。

## 安全与错误

1. CASTGC 只留在 Nova 进程内用于 CAS 交互；不进入断言、握手参数、数据库、日志、
   门户或任何子 MCP。
2. service ticket 只在内存中交给同一受管 MCP 的隐藏握手工具，不写入日志、数据库、
   审计或返回 Agent。Nova 不记录 `serviceUrl`、`loginUrl` 或 ticket；日志只允许
   MCP slug、最终状态和稳定错误码。
3. `serviceUrl` 只接受绝对 HTTPS、公共网络目标，不含 userinfo、fragment、控制字符
   或已有 ticket。回环、私网、链路本地和保留地址字面量直接拒绝。提供者必须继续执行
   DNS 解析、重定向和实际网络访问检查；`loginUrl` 由 Nova 复检授权后签发，提供者
   直接在当前会话中导航，不再校验其与 `serviceUrl` 的全等或编码关系。
4. 浏览器、Chromium、页面正文和站点 Cookie 归提供者管理。提供者按 `sub` 和
   `agent_id` 隔离 context，不共享 Cookie 或 localStorage，不向 Agent 返回原始 DOM、
   Cookie、密码或 ticket；页面内容始终是不可信数据。
5. 需要验证码、二次验证、同意条款或其他敏感输入时，提供者返回
   `requires_human`，不尝试代填。`reason` 去除 URL、ticket 和控制字符并限制长度。
6. Nova 与门户不运行、内嵌或接管浏览器，不提供截图、iframe、键鼠控制或页面正文。
7. 失败以主 MCP 的工具错误返回：会话失效为 `NO_ACTIVE_SESSION`，未授权或已撤销为
   `ACCESS_DENIED`，CAS 或提供者不可用为 `UPSTREAM_UNAVAILABLE`。Nova 不把失败包装成
   `completed`，也不返回上游原始异常。
8. 不保存登录请求或批准记录，因此没有跨请求 TTL、过期状态或需要撤销的内存队列。
   权限仍以每次请求的实时复检为准。

## 曾经否决的方案

- **把 CASTGC 或门户 Cookie 交给子 MCP。** 上游或浏览器一旦泄露，攻击者将获得用户
  全部校内权限；一次性 ticket 把暴露范围限制在一个 service。
- **逐次登录弹出门户审批页。** 原工具调用先结束，用户批准后还需要额外状态查询，
  Agent 容易误判控制权没有返回；待批准和批准缓存还引入过期与撤销同步问题。安装和
  OAuth 的一次性高风险确认配合每次实时复检，已经给出足够明确的委托边界。
- **按 origin 自动批准所有回调。** 同一 origin 的不同路径和参数仍是不同 CAS
  service；ticket 应绑定提供者实际请求的完整 `serviceUrl`。
- **在 Nova 中运行浏览器或把画面交给门户。** 会把页面内容、浏览器崩溃域和键鼠控制
  带进身份网关，也阻止第三方浏览器 MCP 复用同一契约。
- **由 Agent 直接调用握手工具。** Agent 能接触 ticket 或伪造交接目标；握手必须留在
  Nova 的可信边界内。
- **为失败结果保留待重试队列。** 浏览器会话由提供者持有，跨调用恢复容易把陈旧的
  `sessionId` 和 ticket 绑定到错误页面；失败后由 Agent 重新发起原操作更确定。
