# persistence

PostgreSQL 的唯一归属地。应用模块只通过 `src/persistence/api.ts` 使用它。

相关文档：[架构总览](../../docs/architecture.md)、[数据库权限](../../docs/database-permissions.md)。

## 分层

```text
pool.ts / migrate.ts        连接和 schema 生命周期
query.ts                    与业务无关的 SQL 执行器、CRUD builder、QueryBuilder
schema.ts                   TABLES
statements/<domain>.ts      按领域分组的 SQL 工厂
store.ts                    事务、锁顺序、跨语句编排；实现聚合端口
api.ts                      公开 Store、连接/迁移、端口和窄读模型
records.ts                  跨模块交换的窄读模型；不暴露 SQL 列形状
types.ts                    内部 SQL 行类型和命令输入
```

## 端口

- `UserReader` / `UserStore`
- `SessionReader` / `SessionStore`
- `AgentStore`
- `EventStore`
- `OAuthRepository` / `OAuthStore`
- `AuthStore` = `UserStore + SessionStore + AgentStore + EventStore`

端口使用领域动词（`claimDueSession`、`consumeOAuthAuthorizationCode`），不暴露通用的
`select(table, where)`。返回值是 `records.ts` 中的窄读模型；`types.ts` 的 `*Row` 和
`New*Input` 只服务于 SQL、事务和测试，不从 `api.ts` 导出。

## 加一个查询

1. 在对应 `statements/<domain>.ts` 增加语句工厂，SQL 只写在这里。
2. 在 `store.ts` 编排事务/锁并实现端口方法；不要在应用模块拼 SQL。
3. 如果返回新形状，更新 `types.ts` 的行类型、`records.ts` 的公开读模型和端口签名。
4. 表结构变化写新迁移，不改已应用文件。

## 规则

- `pg` 只能在这里 import。
- 用户级读写必须显式带 `userId`；跨用户查询只用于后台任务。
- 迁移校验和不可伪造；删除数据必须先备份并得到明确确认。
