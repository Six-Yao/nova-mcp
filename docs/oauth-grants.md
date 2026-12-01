---
date: 2026-12-01
status: current
code:
  - db/migrations/002_oauth_client_labels.sql
  - src/core/domain.ts
  - src/persistence/storeTypes.ts
  - src/persistence/store.ts
  - src/oauth/service.ts
  - src/auth/sessionService.ts
  - src/portal/pages/dashboard.ts
  - src/portal/pages/auth.ts
  - src/server/http.ts
---

# OAuth Grants

## 是什么

OAuth 授权是某个用户对某个动态注册客户端的授权。客户端名称由客户端自行声明，同一
用户可以多次授权同名客户端，因此需要由用户补充一个设备备注来区分不同设备、工作区或
安装实例。

本文定义设备备注、单客户端撤销以及它们与受管 MCP 安装的关系。认证协议本身仍由
[`managed-mcp.md`](./managed-mcp.md) 约束。

## 目标与非目标

目标：

- 授权确认页允许用户填写设备备注，默认使用客户端名称。
- 设备备注按用户和客户端隔离，不进入全局客户端注册信息。
- Dashboard 可以区分同名 OAuth 授权，并单独撤销其中一个客户端。
- 单客户端撤销同时清理其 token、未兑换授权码、安装和代理会话。

非目标：

- 不按 `client_name` 自动合并动态注册客户端。
- 不在 Dashboard 修改已授权客户端的备注；重新授权时更新。
- 不自动撤销同名客户端的历史授权；多设备可能同时有效。
- 不提供长期保存的授权历史；Dashboard 只展示仍有有效 token 的客户端。

## 契约

### 设备备注

授权确认页新增文本输入 `device_label`：

- 默认值为客户端注册时的 `client_name`。
- 提交前去除首尾空白并折叠连续空白。
- 长度限制为 1–80 个字符。
- 用户未提交或提交空值时，服务端回退到截断后的 `client_name`。
- 超过 80 个字符返回 `INVALID_INPUT`，授权码不签发。

备注只展示给当前用户，必须经过 HTML 转义，不写入日志或审计事件。备注不参与 OAuth
协议判断，也不能用于推断用户或客户端身份。

### 持久化

备注属于 `(user_id, client_id)`，不属于全局 `oauth_clients`，也不复制到每一对
access/refresh token。

新增 `nova.oauth_client_labels`：

```text
user_id      uuid
client_id    text
device_label text
created_at   timestamptz
updated_at   timestamptz
PRIMARY KEY (user_id, client_id)
```

用户允许授权时，先校验并 upsert 备注，再创建授权码；备注写入失败则不签发授权码。
用户拒绝授权时不写备注。已有客户端没有备注时，展示层回退到 `client_name`。

查询用户当前 OAuth 客户端时左连接备注表，返回带 `deviceLabel` 的用户视图。服务层和
Portal 不使用全局客户端对象承载用户备注，避免跨用户串值。

### 单客户端撤销

新增 Portal 路由：

```text
POST /oauth/clients/revoke
form: client_id
```

请求必须同源并使用当前门户登录态。撤销只影响当前用户和指定 `client_id`：

1. 吊销该用户该客户端的 access/refresh token。
2. 失效该用户该客户端尚未兑换的 authorization code。
3. 软撤销该 OAuth principal 的全部受管 MCP 安装及代理会话。
4. 删除该用户该客户端的设备备注。
5. 清理该用户数据缓存。

撤销不退出南京大学登录，不吊销 Agent session，也不影响其他 OAuth 客户端。操作可重复
执行：没有有效 token、授权码或安装时仍返回成功。成功后跳转
`/dashboard?ok=revoked`。

撤销后，客户端下一次请求会因凭据失效收到 401 并重新授权；重新授权后需要重新安装
受管 MCP。

### 退出登录

退出登录仍是用户级清理，并覆盖新增的授权元数据：除 NJU 会话、Agent binding、OAuth
token、全部安装和代理会话外，还失效该用户所有未兑换 authorization code，并删除全部
设备备注。

### Portal

- 授权确认页：设备备注输入框，默认值为客户端名称。
- Dashboard：“OAuth 授权”按备注展示，主标题为备注，辅助显示 `client_name` 和
  `client_id`，每行提供“撤销授权”。
- MCP 安装页：OAuth principal 使用设备备注作为选择项标题；没有备注时回退到
  `client_name`。

## 安全与错误

- 备注查询、写入和撤销都必须带当前 `user_id`；相同 `client_id` 的其他用户不受影响。
- 撤销必须同源，缺少门户登录态时跳转登录，跨站请求返回 `ACCESS_DENIED`。
- `client_id` 缺失或格式不正确返回 `INVALID_INPUT`；重复撤销保持幂等。
- 未兑换授权码必须与 token 一起失效，避免撤销后仍能通过旧 code 获得新 token。
- 撤销使用软撤销保留 token 和安装审计；备注属于用户输入，直接删除。
- 错误不得回显其他用户、其他客户端或内部 SQL 信息。

## 曾经否决的方案

- **在全局 `oauth_clients` 增加 `device_label`。** 同一客户端可能被多个用户授权，
  备注会跨用户覆盖或泄露。
- **在每个 `oauth_tokens` 记录上保存备注。** access/refresh 轮换会重复写入并产生漂移，
  同一客户端多个 token family 时归属不明确。
- **只保存到 authorization code。** code 兑换后记录不再适合 Dashboard 长期展示。
- **按 `client_name` 或回调地址自动合并客户端。** 动态注册不证明设备身份，多设备会
  被错误合并。
- **撤销时只吊销 token。** 未兑换 code 仍可换取新 token，安装也会留下失效记录。
- **硬删除 token 或安装。** 会破坏审计和幂等语义；继续使用软撤销。
