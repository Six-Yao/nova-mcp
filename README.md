# Nova MCP

Nova 的目标是为南京大学统一身份认证提供 MCP 网关，并让第三方 MCP 在用户授权下访问
南大身份与数据，同时永远不接触密码、CASTGC 或门户 Cookie。

## 从这里开始

1. `AGENTS.md`：Agent 工作协议、目标模块和边界规则。
2. `docs/README.md`：文档索引、阅读路线和单一事实来源。
3. `docs/AGENTS.md`：文档写作规范。
4. `docs/architecture.md`：目标架构和能力边界。
5. `docs/managed-mcp.md`：受管 MCP 的身份与代理契约。
6. `docs/data-plane.md`：南大数据面契约。
7. `docs/invariants.md`：安全底线。

## 分支模型

实现落地时，先按 `docs/AGENTS.md` 更新文档状态，再写代码
