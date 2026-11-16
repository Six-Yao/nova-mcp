# portal

浏览器控制台。公开入口是 `src/portal/api.ts`。

## 内容

- `pages.ts`：登录、dashboard、Agent 登录页；共享的 `layout`、`escapeHtml`、
  `errorPage` 和 CSS 外壳。
- `http.ts`：`/`、`/login`、`/dashboard`、`/agent-login`、`/verify`、`/logout` 表单处理。
- `rateLimit.ts`：进程内滑动窗口限流。
- `api.ts`：只暴露 `handlePortal`、HTML 外壳/错误页和限流器。

## 规则

- 只通过 `SessionService` 访问业务，不直接碰数据库或 CAS。
- 所有用户输入进入 HTML 前必须 `escapeHtml`。
- 表单 POST 必须检查 `Origin` / `Sec-Fetch-Site`。
- 门户 Cookie 只用于浏览器身份，不是 `/mcp` 凭证。
- 删除或改变页面行为前先确认现有集成测试和 Host 兼容性。
