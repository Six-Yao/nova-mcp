---
date: 2026-12-22
status: current
code:
  - src/core/domain.ts
  - src/core/crypto.ts
  - src/core/errors.ts
  - src/auth/box.ts
  - src/auth/boxConnection.ts
  - src/auth/fileDelivery.ts
  - src/auth/sessionService.ts
  - src/auth/api.ts
  - src/mcp/proxy.ts
  - src/mcp/invoker.ts
  - src/server/http.ts
  - src/portal/pages/dashboard.ts
  - src/portal/pages/auth.ts
  - src/portal/pages/docs.ts
  - src/persistence/store.ts
  - src/persistence/storeTypes.ts
  - src/index.ts
  - db/migrations/003_file_delivery.sql
  - test/box.test.ts
  - test/fileDelivery.test.ts
---

# File Delivery

## 是什么

Nova 在用户登录时自动开通其个人 NJU Box 专用资料库，并保存该资料库的库级读写
凭证。子 MCP 在获得 `nova-file:deliver` 授权后，通过 Nova 文件控制面为一次文件
交付取得受目录限制的上传能力，把受登录态保护的文件直接写入用户 Box；随后 Nova
签发单文件下载链接，由用户本地 Agent 直接下载。文件正文只经过
`子 MCP → Box → 本地 Agent`，Nova 不接收、不缓存、不代理文件字节。

```text
用户登录 Nova ─► CAS 登录成功 ─► 开通 Box 专用资料库，保存库级 rw token
                                                  │
Agent ─► 子 MCP ─► Nova 文件控制面 ◄──────────────┘
                     │  1. 建交付目录，签发目录级 upload-link
                     │  2. 子 MCP 直传文件到 Box
                     │  3. 签发单文件 download-link
                     ▼
                  Box ─► 本地 Agent 下载
                     │
                  到期或清理：删除交付目录
```

设计约束：

- 用户零配置：登录 Nova 即完成 Box 专用资料库和库级 token 的开通。
- 文件字节不经过 Nova，也不进入 MCP 结果或模型上下文。
- 子 MCP 只拿到本次交付的临时能力，接触不到长期 Box token 或整库权限。
- 用户本地 Agent 直接从 Box 下载，不经过 Nova。
- 交付结束或过期后，Box 上的临时目录可被清理。

非目标：

- 不建设 Nova 文件存储，不提供 Nova 下载代理或反向代理。
- 不向子 MCP 下发长期 Box token；不在 Nova 保存账号级 token 或用户密码。
- 不提供网盘浏览、文件管理、跨用户发送或公开分享。
- 不接受子 MCP 传入任意 Box 路径或任意操作。
- 不解析、预览、执行或索引文件内容。
- 不上传后校验文件是否存在、大小、文件名或摘要；上传结果由子 MCP、Box 和用户
  承担。
- 不通过 CAS 自动登录 Box。Box 使用统一身份账号密码登录；Nova 在登录时复用
  同一份内存凭据完成开通。

## 契约

### Box 开通

- 门户登录和 Agent 登录在 CAS 登录成功后，使用本次登录提交的统一身份账号和密码
  调用 Box：
  1. `POST /api2/auth-token/` 换取账号级 token，只保存在本次请求内存。
  2. 在用户的个人资料库中查找名为 `nova-file-relay` 的资料库；不存在则创建。
  3. 查找 `app_name=nova` 的库级 token；不存在则创建 `permission=rw` 的库级 token。
  4. 将资料库 ID 和库级 token（加密）保存到 Nova，与用户绑定。
- 账号级 token 和密码在请求结束后立即丢弃，不落库、不写日志、不进入审计。
- 每次登录幂等开通：已有资料库和 `nova` token 时复用，不重复创建。
- Box 开通失败（两步验证、验证码、网络、配额等）不阻断 CAS 登录；门户记录
  失败状态并在下次登录重试，控制台展示失败提示，不包含上游细节。已有可用库级
  token 不因后续开通失败而被清除；只有 Box 拒绝或无法解密已存 token 时才失效。
- 退出登录清除 Nova 保存的库级 token。Nova 不持有账号级 token，无法在 Box 侧
  自动撤销该库级 token；用户在 Box 资料库设置中删除 `nova` token 后立即失效，
  下次登录会重新生成。
- 专用资料库只用于 Nova 文件交付，交付文件统一放在 `/nova-deliveries/` 下。

### 授权与 scope

- 文件交付使用独立 scope `nova-file:deliver`。
- 受管 MCP 注册时把它写入 `allowed_scopes`；用户安装或 OAuth 授权时整体确认，
  与数据面 scope 采用同一套规则，见 [`data-plane.md`](./data-plane.md)。
- 门户安装页和 OAuth 授权页说明：该 MCP 可以把文件写入用户 Box 专用资料库，并让
  本地 Agent 通过单文件链接下载；Nova 不保存文件正文。
- 每次文件控制面请求复检：file token 有效、用户存在 active 南京大学会话、principal
  和安装未撤销、安装 scope 覆盖 `nova-file:deliver`、用户 Box 连接可用。

### File token

代理每个 `/mcp/<slug>` 请求时，如果安装 scope 包含 `nova-file:deliver`，在签发身份
断言和 data token 的同时签发 file token，通过 `X-Nova-File-Token` 请求头转发给上游。
上游调用文件控制面时放入 `Authorization: Bearer <token>`。

```text
aud = nova-file
sub / nju_sub
principal_kind / principal_id
managed_mcp_id
installation_id
scope
jti
iat / exp（固定 5 分钟）
```

- file token 只被文件控制面接受；不能访问 `/mcp`、`/mcp/<slug>` 或数据面。
- file token 的 `scope` 固定为 `nova-file:deliver`，并且必须被安装 scope 和该 MCP
  的 `allowed_scopes` 共同覆盖。
- token 无状态签发，依靠短 TTL、交付归属和清理状态失效，不为单个 token 提供撤销接口。
- 未授权 `nova-file:deliver` 的请求不签发 file token。

### 文件控制面

所有端点位于 `/nova/v1/file-deliveries`，只接受元数据，不接受文件流、multipart、
base64 或任意 URL。

需要请求体的端点只接受 `application/json` 元数据。缺少必需字段、JSON 语法错误、
JSON 不是对象或包含未声明字段时返回 `INVALID_INPUT`；非 JSON 的 `Content-Type`
返回 `UNSUPPORTED_MEDIA_TYPE`，请求体超过元数据上限返回 `PAYLOAD_TOO_LARGE`。

1. `POST /nova/v1/file-deliveries` 创建交付。请求只包含文件名：

   ```json
   {
     "filename": "Ch08.1 Graph - Representation and Traversal.pdf"
   }
   ```

   Nova 生成随机 `deliveryId`，在 Box 创建 `/nova-deliveries/<deliveryId>/` 并申请
   目录级上传链接，返回：

   ```json
   {
     "deliveryId": "fd_...",
     "filename": "Ch08.1 Graph - Representation and Traversal.pdf",
     "upload": {
       "url": "https://box.nju.edu.cn/seafhttp/upload-api/...",
       "method": "POST",
       "formField": "file",
       "fields": {
         "parent_dir": "/nova-deliveries/fd_.../"
       },
       "expiresAt": "2026-12-22T02:05:00.000Z"
     }
   }
   ```

   上传使用 `multipart/form-data`：先写入 `upload.fields` 中的全部字段，再把文件
   写入 `file` 字段。`parent_dir` 必须随表单提交，Box 会用 token 内绑定的目录校验
   它；上传链接不能读取、列举或覆盖同库其他内容。上传链接默认 1 小时过期，以 Box
   实际配置为准。

2. 子 MCP 用上传链接把文件直接传到 Box，文件字节不进入 Nova 请求。Nova 不跟踪
   上传是否完成，也不校验文件是否存在、大小、名称或摘要；上传失败、过慢或文件名
   变化由子 MCP、Box 和用户承担。

3. 子 MCP 调用 `POST /nova/v1/file-deliveries/<id>/download` 申请单文件下载链接。
   Nova 按 `/nova-deliveries/<id>/<filename>` 向 Box 申请下载链接；Box 返回 404 时
   映射为 `NOT_FOUND`，其他错误映射为公开错误，不转发上游正文。成功响应：

   ```json
   {
     "deliveryId": "fd_...",
     "filename": "Ch08.1 Graph - Representation and Traversal.pdf",
     "download": {
       "url": "https://box.nju.edu.cn/seafhttp/files/...",
       "method": "GET",
       "expiresAt": "2026-12-22T02:05:00.000Z",
       "singleUse": true
     }
   }
   ```

   下载链接可能单次有效，Nova 按单次有效处理；子 MCP 把 download 返回给本地 Agent，
   Agent 直接下载，不经过 Nova，不应转发或重复使用链接。

4. Agent 下载失败或链接过期时，子 MCP 再次调用下载申请接口，Nova 重新签发链接。

5. `DELETE /nova/v1/file-deliveries/<id>` 结束交付并删除 Box 目录，成功后返回 204。
   删除失败时交付立即停止服务，保留待清理状态并由后台重试。到期清理也会删除目录；
   删除后上传链接因目标目录不存在而失效，下载链接随文件删除失效。

### 生命周期与清理

- Nova 只记录交付归属、清洗后的文件名、Box 路径、创建时间、过期时间和清理状态，
  不跟踪上传进度，也不校验文件是否存在、大小或摘要。
- 交付在创建后固定 30 分钟过期；过期后拒绝新的下载申请，并清理 Box 目录。目录删除
  后上传链接随之失效。
- 后台清理按到期时间扫描交付，并重试未完成的删除，调用 Box 删除
  `/nova-deliveries/<deliveryId>/`。删除失败保留待清理状态，并在 60 秒重试租约后
  再次尝试；多实例通过租约避免重复删除，状态写入必须确认租约归属。日志记录
  deliveryId、用户、MCP、状态和错误码。Box 返回目录不存在时按清理成功处理。
- 用户卸载 MCP、退出登录或撤销 Box token 后，新的文件控制面请求立即失败；已经签发
  的下载链接只能等待过期或由 Box 侧撤销。
- Box 删除目录可能进入回收站，目录会立即失效，但不保证立即物理删除；门户和文档
  如实说明这一限制。

### 归属与失败处理

- Nova 不设置单文件大小、上传超时、重试或并发上限；上传失败、过慢和文件名不一致
  由子 MCP 和用户承担，Box 的错误映射为公开错误，不转发上游正文。
- 上传链接不可单独撤销；删除交付目录可使其失效。
- 控制台展示 Box 连接状态：已开通、未开通或失败；不展示库级 token、账号级 token、
  文件列表或文件正文。
- `/docs` 的开发者文档补充文件控制面端点、`X-Nova-File-Token`、上传字段、下载流程
  以及错误码。

## 安全与错误

- 密码只在登录请求内用于 CAS 和 Box 开通；账号级 token 只在内存中存在；二者都不
  落库、不写日志、不进入审计。
- 库级 token 使用独立派生密钥和绑定用户、资料库的 AAD 加密保存，只出现在 Nova 调用
  Box 的请求中；不向子 MCP、本地 Agent、门户或浏览器暴露。
- file token 绑定用户、principal、安装和 MCP，只接受 `aud=nova-file`。
- 交付目录由 Nova 根据随机 `deliveryId` 决定；请求中的 `filename` 经 NFC 规范化
  和首尾空白清理后作为目录内文件名，拒绝空名、`.`、`..`、路径分隔符、控制字符
  以及超过 255 字节的名称；调用方不能指定 Box 路径。
- 上传链接只覆盖本次交付目录，下载链接只覆盖单个文件；不生成目录级分享链接。
- 文件正文、base64、multipart 和任意 URL 代理不得进入 Nova 的 HTTP 路由、MCP 结果、
  数据库、日志或审计。
- 日志只记录 requestId、deliveryId、用户、principal、MCP、状态和错误码；
  不记录源 URL、文件名原文、文件内容、token、Cookie 或下载链接。
- 统一错误形状沿用现有网关：

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | 元数据缺失、JSON 格式或字段错误、请求体非法 |
| 401 | `AUTH_REQUIRED` | file token 缺失、签名错误或过期 |
| 403 | `ACCESS_DENIED` | 无 active 会话、安装已撤销或身份属性不满足 |
| 403 | `SCOPE_REQUIRED` | 安装 scope 不含 `nova-file:deliver` |
| 404 | `NOT_FOUND` | 交付不存在、已过期、不属于调用方或 Box 中无文件 |
| 405 | `METHOD_NOT_ALLOWED` | 端点不支持该 HTTP 方法 |
| 413 | `PAYLOAD_TOO_LARGE` | JSON 元数据请求体超过上限 |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | 非 JSON 请求或提交正文时未声明 JSON |
| 424 | `BOX_NOT_CONNECTED` | 用户 Box 未开通或库级 token 失效 |
| 424 | `UPSTREAM_UNAVAILABLE` | Box 不可用或返回不可解析 |
| 500 | `INTERNAL` | 未分类错误，不泄露内部细节 |

## 曾经否决的方案

- **按次创建临时整库 rw token。** Seafile 创建和删除库级 token 需要账号级权限，
  库级 token 不能管理 token；临时 token 的权限也是整个资料库，无法限制到单次交付。
- **Nova 保存账号级 Box token。** 账号级 token 覆盖用户整个 Box，泄露代价远高于
  库级 token，也违背最小权限。
- **用户手动创建资料库并粘贴 token。** 可控但门槛高；登录时自动开通可以做到零配置。
- **Nova 中转、缓存或落盘文件。** 会把带宽、超时、存储和泄露责任带回 Nova。
- **上传后由 Nova 校验元数据、大小或摘要。** 需要额外配置和状态机，而且 Nova 不
  读取正文也无法独立验证摘要；交付结果由 Box 和子 MCP 自行承担。
- **把文件放进 MCP 结果或 base64。** 受响应大小和模型上下文限制，不适合通用文件。
- **把源 URL 或源站 Cookie 直接交给本地 Agent。** Agent 没有源站登录态；交出 Cookie
  或 CASTGC 又会扩大暴露面。
- **使用目录级分享链接。** 会暴露同目录其他文件，且可能长期有效。
- **让子 MCP 传入目标 URL 或 Box 路径。** 引入任意抓取和越权访问面。
- **让用户本地 Agent 开放接收端口。** 需要处理 NAT、入站暴露和认证，增加攻击面。
