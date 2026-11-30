# mcp

MCP 工具与 Streamable HTTP 传输。公开入口是 `src/mcp/api.ts`。

相关文档：[受管 MCP](../../docs/managed-mcp.md)、[数据面目标](../../docs/data-plane.md)、
[架构总览](../../docs/architecture.md)。

## 内容

- `http.ts`：`/mcp` 身份裁决（OAuth 或 `?session=1`）、CORS、transport 生命周期。
- `proxy.ts`：`/mcp/<slug>` 受管 MCP 代理、断言注入、上游会话封存与流式转发。
- `tools.ts`：六个工具的 schema 和返回形状。
- `server.ts`：创建 SDK MCP server，注册工具。
- `context.ts`：`ToolContext`，只含 `AuthContext` 和当前 Agent 会话。

## 公开 API

`handleMcp`、`McpRequestContext`、`handleManagedMcpProxy`、`ManagedProxyContext`。
server 只挂载请求处理器；`createMcpServer`、`ToolContext` 和 `TOOL_COUNT` 供模块内部与
单元测试使用。

## 规则

- 身份只从请求本身来：OAuth bearer 或 `Mcp-Session-Id`；绝不从工具参数或 User-Agent 猜。
- OAuth 请求会清空同时出现的 Agent session，防止身份串线。
- 静态 bearer 已移除；非 OAuth Authorization 一律 401。
- 工具错误使用公开错误形状，不泄露 SQL、堆栈或秘密。
- SDK transport 使用 `sessionIdGenerator: undefined`；`Mcp-Session-Id` 是 Nova 自己的
  `agent_sessions` 行。
- `/mcp/<slug>` 不允许匿名 initialize；OAuth 或已绑定的 Agent session 二者必居其一。
- 上游只收到短期断言和协议头，客户端 Authorization/Cookie 必须剥离。
