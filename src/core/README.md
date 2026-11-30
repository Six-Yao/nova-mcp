# core

共享内核。其他模块只通过 `src/core/api.ts` 使用它；`core` 不 import 任何业务模块。

相关文档：[架构总览](../../docs/architecture.md)、[安全不变量](../../docs/invariants.md)。

## 内容

- `domain.ts`：`UserStatus`、`SessionStatus`、`SessionSource`、`UserSummary`、
  `AgentSessionRef`、`AuthContext` 等跨模块词汇。
- `contracts.ts`：打断 `auth ↔ oauth` 环的窄接口 `SessionLookup`、`OAuthGrantAdmin`、
  `BrowserLogin`。
- `config.ts` / `errors.ts` / `logger.ts`：配置加载、公开错误、结构化日志（含脱敏）。
- `token.ts`：令牌前缀、HMAC 哈希、IP 哈希、bearer 解析。
- `http.ts`：body 读取、Cookie、JSON/HTML 响应、客户端 IP、安全头。
- `crypto/`：CASTGC AES-GCM、门户 Cookie 签名、Ed25519 断言、fingerprint。

## 规则

- 不在这里写 SQL、HTTP 路由或业务事务。
- 新增跨模块类型时先判断是否真的共享；只被一个模块使用的类型留在该模块。
- `NOVA_MASTER_KEY` 派生逻辑一旦改动，所有已存数据都会失效；不要改派生上下文。
