---
date: 2026-11-30
status: target
planned_code:
  - src/mcp/tools.ts
  - src/auth/sessionService.ts
  - src/server/http.ts
---

# MCP Catalog

## 是什么

主 MCP 需要让 Host / Agent 在不逐个试探的情况下知道当前用户可用哪些受管 MCP、每个
MCP 的功能摘要、scope 范围，以及当前 principal 是否已经安装。v1 以 MCP 工具
`nova_list_mcps` 暴露，不新增 REST 路由。

## 目标与非目标

目标：

- 按当前用户和 principal 返回可用 MCP，不返回其他用户或 principal 的安装状态。
- 返回 MCP 的 `slug`、名称、功能摘要、scope、安装状态和代理入口。
- 支持只查看已安装 MCP，供 Agent 选择下一步操作。

非目标：

- 不在目录中复制每个上游 MCP 的 `tools/list` schema。
- 不在目录请求期间连接上游 MCP；工具级能力由调用方连接 `/mcp/<slug>` 后获取。
- 不返回 `upstream_url`、断言、data token 或其他服务端配置。
- 不把目录当作授权结果；真正调用仍由代理和数据面逐请求复检。

## 契约

### 工具

```json
{
  "name": "nova_list_mcps",
  "arguments": {
    "installedOnly": false
  }
}
```

`installedOnly` 可选，默认 `false`。工具要求已登录的 Agent 或 OAuth 会话；没有身份时
返回 `AUTH_REQUIRED`。

### 返回

```json
{
  "principal": {
    "kind": "agent",
    "id": "6a1b2c3d-..."
  },
  "mcps": [
    {
      "slug": "timetable",
      "name": "课表",
      "description": "查询当前学期课表",
      "scopes": ["nju-academic:read"],
      "installed": true,
      "grantedScopes": ["nju-academic:read"],
      "endpoint": "/mcp/timetable"
    }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `principal` | 当前请求的 Agent 或 OAuth 客户端，不接受调用方传入 |
| `slug` | 受管 MCP 的稳定标识 |
| `name` | 展示名称 |
| `description` | 功能摘要；不是工具 schema |
| `scopes` | 该 MCP 注册的 `allowed_scopes` |
| `installed` | 当前 principal 是否有未撤销安装 |
| `grantedScopes` | 当前 principal 的安装 scope；未安装时为空数组 |
| `endpoint` | 受管 MCP 的相对入口，例如 `/mcp/timetable` |

只返回 `published` 且当前用户身份属性满足 `required_attributes` 的 MCP。结果按名称和
`slug` 稳定排序。`description` 用来表达“这个 MCP 做什么”；需要工具级参数和返回结构
时，调用方连接 `endpoint` 并执行标准 MCP `tools/list`。

### 使用流程

```text
Host / Agent ── nova_list_mcps ──► 主 MCP
      │                              │
      │                              └─ 返回可用 MCP、scope、安装状态、endpoint
      │
      ├─ 需要安装 ──► /apps/<slug>
      │
      └─ 已安装 ──► /mcp/<slug> ── tools/list / tools/call
```

子 MCP 执行工具时，仍使用代理转发的 `X-Nova-Data-Token` 调用
`/nju/v1/resources/:namespace/:resource`。目录只帮助发现和选择，不携带数据。

## 安全与错误

- 身份只来自当前 MCP 请求的 OAuth bearer 或 Agent session，不接受工具参数里的
  `userId`、`principalId` 或 `clientId`。
- 不返回 `upstream_url`，避免把服务端拓扑暴露给 Host。
- 不返回其他 principal 的安装 scope。
- 目录结果不缓存跨用户内容。
- 工具失败返回统一的 MCP 错误形状；未登录返回 `AUTH_REQUIRED`。

## 曾经否决的方案

- **目录请求逐个调用上游 `tools/list`。** 延迟、超时和 SSRF 面都会放大；工具 schema
  应由调用方直接连接对应 MCP 获取。
- **把上游工具 schema 复制进 Nova 数据库。** schema 会过期，还会把核心变成上游工具
  注册表。
- **按 `client_name` 或 User-Agent 推断当前 Agent。** 身份只来自凭据。
- **让调用方传 `userId` 查询别人的 MCP。** 会把目录变成跨用户信息泄露面。
- **目录返回 data token。** token 属于代理请求生命周期，不能进入可缓存的目录结果。
