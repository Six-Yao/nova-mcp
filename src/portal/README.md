# portal

浏览器控制台。公开入口是 `src/portal/api.ts`。

相关文档：[架构总览](../../docs/architecture.md)、[受管 MCP](../../docs/managed-mcp.md)。

## 内容

- `content/site.ts`：站点名、页脚、导航文案。
- `content/home.ts`：首页文案、目录空状态、开发者区块。
- `content/docs.ts`：开发者文档文案、终端示例和 JWT 示例。
- `pages.ts`：只负责页面结构和渲染；共享的 `layout`、`portalNav`、`escapeHtml`、
  `errorPage` 和 CSS 外壳。
- `http.ts`：`/`、`/docs`、`/login`、`/dashboard`、`/agent-login`、`/verify`、`/logout` 表单处理。
- `rateLimit.ts`：进程内滑动窗口限流。
- `api.ts`：只暴露 `handlePortal`、HTML 外壳/错误页和限流器。

公开文案改动优先改 `content/`，不要把新的整段文案写回 `pages.ts`。文档文案用反引号
标记行内代码，渲染时会转成等宽样式；不要在这里写 HTML。

## 规则

- 只通过 `SessionService` 访问业务，不直接碰数据库或 CAS。
- 所有用户输入进入 HTML 前必须 `escapeHtml`。
- 表单 POST 必须检查 `Origin` / `Sec-Fetch-Site`。
- 门户 Cookie 只用于浏览器身份，不是 `/mcp` 凭证。
- 删除或改变页面行为前先确认现有集成测试和 Host 兼容性。
