# 数据库迁移

本目录是数据库 schema 的唯一来源。应用启动时由 `runMigrations()` 按文件名顺序执行
`*.sql`，并把每个文件的 SHA-256 写入 `nova.schema_migrations`。同一迁移已应用后再次
启动只会校验校验和；改动已应用文件会被拒绝。

## 当前迁移

| 文件 | 内容 |
| --- | --- |
| `001_init.sql` | 空库基线：`nova` / `people` schema、核心表、people 投影与视图。 |
| `002_managed_mcp.sql` | 受管 MCP 目录、按 principal 的安装关系、代理会话，以及持久 Agent 唯一索引。 |

`001_init.sql` 的文件头写于 squash 时，仍称自己是“唯一迁移”；这是冻结文件的历史措辞，
不要为了改注释而修改它。当前全新安装实际执行 `001` + `002`。

## 全新安装

```bash
# 1. 集群角色、数据库、schema（超级用户，只需一次）
psql -v ON_ERROR_STOP=1 -v db_name=nova_mcp -v migrator_password=... \
  -v gateway_password=... -v readonly_password=... -f db/bootstrap.sql

# 2. 建表（nova_migrator）
DATABASE_URL=postgres://nova_migrator:...@db:5432/nova_mcp npm run migrate:prod

# 3. 所有权与授权（超级用户，每次迁移批次后重跑）
psql "postgres://ADMIN@db:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql
```

应用在 schema 建好之前不能启动；`db/grants.sql` 必须在迁移之后执行，因为它会给新建的
受管会话表补充 DELETE 权限并重设 people 视图/函数所有权。

## 旧库只能重建

本仓库不保留旧的 `002`–`011` 历史链，也没有从旧库原地升级的路径。旧库的
`nova.schema_migrations` 校验和与当前文件不同，`runMigrations()` 会拒绝启动。升级前先
备份数据库和 master key，确认可以丢弃旧数据后，删除 `nova` / `people` schema（或换新
库），再按上面的全新安装步骤重建。不要在生产库上直接重建而不备份。

## 追加迁移

1. 新建 `0NN_<lower_snake_case>.sql`，编号连续，例如 `003_add_example.sql`。
2. 不要修改任何已经应用过的文件；修正历史错误也用新迁移。
3. 同步更新 `test/unit/migrations.test.ts` 中的 SHA-256 快照和文件列表。
4. 同步更新 `test/integration/schema.test.ts` 的表/列断言（如有 schema 变化）。
5. 新表若要 DELETE，需在 `db/grants.sql` 的显式 `grant delete` 列表中加入；默认只授予
   `select, insert, update`。
6. 在一次性 PostgreSQL 上跑 `npm run test:integration`，再跑全部验证命令。
7. 涉及运维行为时同步更新 `docs/managed-mcp.md`、`docs/architecture.md` 等文档。

删除表/列/数据属于破坏性变更：先备份并取得明确确认。迁移文件不要包含密码、token、
CASTGC 或其他环境相关 secret。
