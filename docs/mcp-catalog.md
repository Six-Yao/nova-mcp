---
date: 2026-12-25
status: current
code:
  - src/mcp/tools.ts
  - src/mcp/invoker.ts
  - src/auth/sessionService.ts
  - src/server/http.ts
  - src/index.ts
---

# MCP Catalog

## 是什么

主 MCP 是 Host / Agent 的唯一入口：它除身份工具外，还负责列出当前用户可用的受管
MCP、按当前 principal 安装或卸载，以及按需读取子 MCP 的工具列表并代理工具调用。

v1 采用控制面加通用路由，而不是把每个子工具静态展开成主 MCP 的原生工具。这样
`tools/list` 保持稳定，客户端不需要因为安装或卸载子 MCP 而重新连接。

## 目标与非目标

目标：

- 按当前用户和 principal 返回可用 MCP，不返回其他用户或 principal 的安装状态。
- 允许 Agent / OAuth 客户端为主 MCP 当前身份安装或卸载受管 MCP。
- 按需读取已安装 MCP 的 `tools/list`，并透传工具描述和输入 schema。
- 通过一个通用工具调用子 MCP 的任意已声明工具，保留 `content`、
  `structuredContent` 和 `isError`。

非目标：

- 不把子 MCP 工具静态复制进主 MCP 的 `tools/list`。
- 不在 `nova_list_mcps` 请求期间连接上游 MCP。
- 不接受调用方传入 `userId`、`principalId`、`clientId`、上游 URL 或任意 host。
- 不返回 `upstream_url`、断言、data token、file token 或其他服务端配置。
- v1 不承诺透传 MCP progress、cancellation 或 sampling；普通工具结果和错误保持
  可用。

## 契约

### 工具总览

| 工具 | 用途 |
| --- | --- |
| `nova_list_mcps` | 列出当前 principal 可见和已安装的受管 MCP |
| `nova_install_mcp` | 为当前 principal 安装一个受管 MCP |
| `nova_uninstall_mcp` | 为当前 principal 卸载一个受管 MCP |
| `nova_list_mcp_tools` | 读取一个已安装 MCP 的 `tools/list` |
| `nova_call_mcp_tool` | 调用一个已安装 MCP 的工具 |

上述五个目录和路由工具都要求已登录的 Agent 或 OAuth 会话；没有身份时返回
`AUTH_REQUIRED`。身份只来自当前 MCP 请求的凭据，不接受工具参数里的身份字段。

### nova_list_mcps

```json
{
  "name": "nova_list_mcps",
  "arguments": {
    "installedOnly": false
  }
}
```

`installedOnly` 可选，默认 `false`。只返回 `published` 且当前用户身份属性满足
`required_attributes` 的 MCP。结果按名称和 `slug` 稳定排序。

```json
{
  "principal": {
    "kind": "agent",
    "id": "6a1b2c3d-..."
  },
  "mcps": [
    {
      "slug": "nju-timetable",
      "name": "南京大学课表",
      "description": "只读查询当前授权用户的南京大学课表，可按学期筛选。",
      "scopes": ["nju-academic:read"],
      "installed": true,
      "grantedScopes": ["nju-academic:read"],
      "endpoint": "/mcp/nju-timetable"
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
| `endpoint` | 受管 MCP 的相对入口，仍可供直接连接 |

### nova_install_mcp

```json
{
  "name": "nova_install_mcp",
  "arguments": {
    "slug": "nju-timetable",
    "userApproved": false
  }
}
```

安装只作用于当前 principal。Agent 安装授予该 MCP 的全部 `allowed_scopes`；OAuth
客户端安装只授予客户端已授权且不超过 `allowed_scopes` 的 scope。重复安装是幂等
更新，不会删除已有安装。

安装 scope 含 `nova-browser:interact` 时，首次调用不创建安装，返回
`needsUserApproval` 和脱敏 `reason`。Agent 向用户说明风险并取得同意后，带
`userApproved: true` 重新调用完成安装。Nova 不保存批准状态，也不提供批准链接。

```json
{
  "installed": true,
  "slug": "nju-timetable",
  "scopes": ["nju-academic:read"]
}
```

未注册、已停用或身份属性不满足时返回错误，不创建安装。

### nova_uninstall_mcp

```json
{
  "name": "nova_uninstall_mcp",
  "arguments": {
    "slug": "nju-timetable"
  }
}
```

卸载只作用于当前 principal。软撤销安装并删除该 principal 在该 MCP 上的代理会话；
已经签发的短期断言只能等过期。

```json
{
  "removed": true,
  "slug": "nju-timetable"
}
```

`removed` 为 `false` 表示当前 principal 本来就没有安装。

### nova_list_mcp_tools

```json
{
  "name": "nova_list_mcp_tools",
  "arguments": {
    "slug": "nju-timetable"
  }
}
```

读取子 MCP 的 `tools/list`，返回工具名、描述、输入 schema 和上游声明的其他字段。
该调用会连接上游，因此要求已安装且上游可达。

```json
{
  "slug": "nju-timetable",
  "tools": [
    {
      "name": "get_timetable",
      "description": "查询南京大学课表。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "term": { "type": "string" }
        }
      }
    }
  ]
}
```

### nova_call_mcp_tool

```json
{
  "name": "nova_call_mcp_tool",
  "arguments": {
    "slug": "nju-timetable",
    "tool": "get_timetable",
    "arguments": {
      "term": "2026-2027-1"
    }
  }
}
```

`arguments` 可选，默认空对象。`slug` 必须是已注册且已安装的 MCP；`tool` 由子 MCP
自己校验。主 MCP 不把调用方凭据转发给子 MCP，而是重新签发短期断言和 data token；
安装 scope 包含 `nova-file:deliver` 时，同时签发 `X-Nova-File-Token`，见
[`file-delivery.md`](./file-delivery.md)。

成功时原样返回子 MCP 的 `CallToolResult`：

```json
{
  "content": [
    {
      "type": "text",
      "text": "本学期课程：..."
    }
  ],
  "structuredContent": {
    "schema": "nju.academic.timetable",
    "version": 1,
    "data": {}
  },
  "isError": false
}
```

子 MCP 返回的工具级错误（`isError: true`）作为正常结果透传；网络、超时、鉴权或协议
错误返回主 MCP 的工具错误。

### 使用流程

```text
Host / Agent ── nova_list_mcps ──► 主 MCP
      │
      ├─ nova_install_mcp ──► 安装到当前 principal
      │
      ├─ nova_list_mcp_tools ──► 读取子 MCP 工具 schema
      │
      └─ nova_call_mcp_tool ──► 主 MCP 代理调用子 MCP
```

客户端可以仍然直接连接 `/mcp/<slug>`；主 MCP 的目录和路由工具不改变这个入口。

## 安全与错误

- 安装、卸载和调用都只使用当前请求身份，不接受调用方传入用户、principal 或
  OAuth client。
- `nova_install_mcp` 不能扩大 OAuth 客户端已有授权；只能取已授权 scope 与 MCP
  `allowed_scopes` 的交集。
- `nova_list_mcp_tools` 和 `nova_call_mcp_tool` 每次重新检查 active 南大会话、
  安装未撤销、scope 和身份属性。
- 主 MCP 不把客户端 `Authorization`、Cookie 或 `Mcp-Session-Id` 透传给子 MCP；
  只使用新签发的短期断言、data token，以及安装 scope 含文件能力时的
  `X-Nova-File-Token`。
- `nova_list_mcp_tools` 的上游响应按请求隔离，不跨用户缓存；错误只暴露稳定错误码，
  不泄露上游 URL、堆栈或原始响应。
- 上游超时、重定向、过大响应和不可解析响应统一返回 `UPSTREAM_UNAVAILABLE`；
  未安装返回 `ACCESS_DENIED`；未知 `slug` 返回 `NOT_FOUND`。

## 曾经否决的方案

- **把每个子工具静态展开进主 MCP 的 `tools/list`。** 客户端缓存和工具 schema 漂移
  会让安装后仍看不到工具；v1 用稳定的通用路由工具。
- **目录请求逐个调用上游 `tools/list`。** 目录查询会耦合所有上游的可用性；工具
  schema 只在显式调用 `nova_list_mcp_tools` 时读取。
- **把上游工具 schema 复制进 Nova 数据库。** schema 会过期，还会把核心变成上游工具
  注册表。
- **让调用方传 `userId` 或 `clientId` 查询或安装别人的 MCP。** 会把目录和安装变成
  跨用户信息泄露面。
- **目录或调用结果返回 data token。** token 属于代理请求生命周期，不能进入可缓存的
  目录结果。
