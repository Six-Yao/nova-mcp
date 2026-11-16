# 数据库迁移

`src/persistence/migrate.ts` 按文件名顺序逐条执行这里的 SQL，每个文件在一个事务里完成，
并把 SHA-256 记入 `nova.schema_migrations`。

## 规则

1. **不要修改已应用的迁移。** 校验和不匹配时迁移和启动都会失败
   （`Migration ... was modified after being applied`）。改表、改列、改数据一律写新文件。
2. **只追加。** 删掉旧文件不会让已有库报错（多余的历史行会被忽略），但会让空白库装不起来。
3. 命名 `NNN_lower_snake_case.sql`，编号连续，单个文件保持可重放的 `if not exists` 风格。
4. 新增迁移后同步做三件事：
   - 把新文件的 `sha256sum` 追加到 `test/unit/migrations.test.ts` 的快照；
   - 用一次性 PostgreSQL 跑 `npm run test:integration`，确认 001→NNN 能从空白库建成；
   - 迁移批次结束后以 bootstrap 超级用户执行 `db/grants.sql`。

## 历史迁移在空白库上是 no-op

`001`–`009` 记录了从 v0.1（静态连接令牌）到当前模型的演进，其中包含回填和清理：
`003` 多租户模型、`006` 把旧模型并入 `nova.users` / `nova.nju_sessions` / `nova.connections`
并删除旧表、`009` 再删掉 `nova.connections` 和 `users.kind` / `users.slug` 伪用户。

在全新的数据库上这些语句匹配 0 行，不产生任何数据，只留下最终 schema。它们保留下来是为了
让已经部署的库沿同一条链升级，**不要**为了“干净”而删除或合并：那会同时破坏已部署库的
升级路径和校验和。

## 迁移一览

| 文件                              | 内容                                                                     |
| --------------------------------- | ------------------------------------------------------------------------ |
| `001_init.sql`                    | v0.1 初始模型：`accounts`、`sessions`、`credentials`、`events`           |
| `002_live_session_uniqueness.sql` | 每个账号只允许一条活跃会话的唯一索引                                     |
| `003_multitenant.sql`             | 多租户模型：`users`、`nju_sessions`、`agents`；`events` 增加 outcome/user_id |
| `004_auth_request_processing.sql` | CAS 登录请求的原子领取与状态机                                           |
| `005_events_network_metadata.sql` | 审计事件补充 `ip_hash`、`user_agent`                                     |
| `006_converge.sql`                | 旧模型并入 `users` / `nju_sessions` / `connections`，删除 v0.1 表        |
| `007_agent_sessions.sql`          | `agent_sessions`、`agent_login_requests`，CASTGC 改为可空                |
| `008_oauth.sql`                   | OAuth 客户端、授权码、token，只存哈希                                    |
| `009_remove_legacy.sql`           | 删除 `connections`、`users.kind` / `users.slug` 和迁移伪用户             |
| `010_people.sql`                  | `people` schema、触发器投影、opaque 子角色、三个自助视图                 |
| `011_people_self_access.sql`      | `people.principal_for_person()`                                          |

## 从零安装

```bash
# 1. 集群级角色、数据库、schema（超级用户，只需一次）
psql -v ON_ERROR_STOP=1 -v db_name=nova_mcp -v migrator_password=... \
  -v gateway_password=... -v readonly_password=... -f db/bootstrap.sql

# 2. 建表（nova_migrator）
DATABASE_URL=postgres://nova_migrator:...@db:5432/nova_mcp npm run migrate:prod

# 3. 所有权与授权（每次迁移批次后都要重跑）
psql "postgres://ADMIN@db:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql
```

`test/integration/schema.test.ts` 在一次性 PostgreSQL 上重复第 2 步，并断言最终对象；
没有 `NOVA_TEST_DATABASE_URL` 时整组跳过。