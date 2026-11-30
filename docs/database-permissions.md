---
date: 2026-11-30
status: current
code:
  - src/persistence
  - db/bootstrap.sql
  - db/grants.sql
  - db/migrations/001_init.sql
  - db/migrations/002_managed_mcp.sql
---

# Database Permissions

## 是什么

Nova 把业务对象放在 `nova`，把“某个人能看到自己的哪些资料”放在 `people`。运行时不是
一个能读全表的共享应用角色：网关用 `nova_gateway` 登录；在需要读取本人 people 资料时，
它在事务里 `SET LOCAL ROLE` 到一个**不透明的、每人一个**的 `u_<32 hex>` 子角色，再查询
security-barrier 视图。这条路径已经在 `Store.readSelfPerson` 中实现，但尚未新增调用它的
MCP 资料读取工具；`whoami` 等工具仍只返回 CAS 公开属性。

这份文档描述当前模型、为什么 MCP/AI 不直接碰数据库、以及部署时必须执行的
`db/bootstrap.sql`、迁移和 `db/grants.sql`。

## 1. 安全边界

- MCP/AI 只调用固定工具，**不持有数据库凭证，也不能提交 SQL**。模型看到的 JSON 来自
  `Store` 的固定查询和工具层；它不能“连接数据库看看”。
- `src/mcp`、`src/portal` 不 import `pg`，也不写 SQL；所有 SQL 在 `src/persistence`。
- `nova_gateway` 是唯一的运行时登录角色，也是本部署信任的代理边界。它可以 `SET ROLE`
  到任意 `u_…` 子角色，也可以为任意 active person 查询 `principal_for_person`；被攻破的
  网关仍能代理读取所有人的 self 视图。因此网关凭证按最高敏感度管理，不能下发给用户、
  MCP 客户端或前端。
- `u_…` 子角色是 `NOLOGIN`、`INHERIT`；`nova_gateway` 自己 `NOINHERIT`。不执行
  `SET ROLE` 时，网关连 `people.v_self_profile` 的 SELECT 都没有，失败关闭。
- 用户没有数据库密码；浏览器和 Agent 拿到的只是 Nova 会话/OAuth 凭证，不是 PostgreSQL
  凭证。

## 2. 角色

| 角色 | 用途 | 权限 |
| --- | --- | --- |
| `nova_bootstrap` | 初始化集群、一次性授权 | 超级用户；只在 `db` 容器 init 和 `db-grants` 任务中使用 |
| `nova_migrator` | 迁移和 DDL | 拥有 `nova_mcp` 库、`nova`/`people` schema 和表；不能 `CREATEROLE` |
| `nova_gateway` | 运行时网关 | `nova` 业务表 DML；`people` 的 `record_identity`/`ensure_principal`/`principal_for_person` 执行权；无 `people` 基表 SELECT；`NOINHERIT` |
| `app_user` | 运行时组角色 | `NOLOGIN`；只被授予 `people.v_self_*` 的 SELECT |
| `u_<32 hex>` | 每人一个子角色 | `NOLOGIN INHERIT`；成员于 `app_user`；被授予 `nova_gateway` |
| `people_view_owner` | people 投影/视图 owner | `NOLOGIN`；只持有 people 基表所需 SELECT/INSERT/UPDATE/DELETE，以及视图和函数所有权 |
| `people_provisioner` | 子角色 provisioning | `NOLOGIN CREATEROLE`；拥有 `ensure_principal`/`principal_for_person`；只读 `people.person`，读写 `people.db_principal` |
| `nova_readonly` | 排障/报表 | 只读 `nova.v_readonly_users`、`nova.v_readonly_sessions`；无 `people` 权限 |

`u_…` 的名字由 person UUID 的十六进制生成，不含学号/工号；`pg_roles` 本身不暴露身份。
身份映射只在 `people.db_principal`，网关通过 `current_user` 查它。

## 3. 本人资料读取事务

网关不把“当前用户”做成可变 session 变量，而是在需要读取本人资料时使用独立事务：

```sql
begin;
set local role u_0123456789abcdef0123456789abcdef;
select username, display_name, department
  from people.v_self_profile;
commit;
```

- `current_user` 是子角色，`session_user` 仍是 `nova_gateway`。
- 视图过滤条件是：

  ```sql
  where p.status = 'active'
    and p.person_id = (
      select dp.person_id
        from people.db_principal dp
       where dp.role_name = current_user::name
         and dp.enabled
    )
  ```

- 没有映射、映射被禁用、person 不是 `active`，或请求没有 `SET ROLE`，视图返回 0 行或
  直接因权限不足失败。`ensure_principal` 的 `on conflict ... do nothing` 保证已禁用的
  principal 不会因为下一次登录被悄悄重新启用。
- 角色名不是任意字符串：`Store` 从 person UUID 派生 `u_<32 hex>`，只允许
  `^u_[0-9a-f]{32}$`，再执行 `SET LOCAL ROLE "…"`；`principal_for_person` 的结果还必须
  与派生值完全一致，否则事务失败。SQL 文本中不会出现调用方提供的角色名。
- 读取顺序是固定的：先查 `principal_for_person`，确认 principal 存在且已启用；再在同一
  连接上 `SET LOCAL ROLE`；最后只查 `v_self_profile`/`v_self_contact`/`v_self_identity`。
  任一视图查不到 profile 就返回 `null`，不会退回 gateway 的共享身份。
- 子角色只 `INHERIT app_user`；`app_user` 本身 `NOINHERIT`，避免角色链意外继承。

`Store.readSelfPerson(personId)` 是当前唯一的读取入口；它要求调用方传入**已经认证的
user id**，不接受来自模型的“目标用户”参数。应用层还没有 MCP 工具调用它：`whoami` 等
仍从 CAS 身份读取公开属性，`people` 的 DB 强制读取能力已就绪，但还没有面向模型的
资料读取工具。不要把它描述成“每个请求都已自动执行”。

## 4. 表与视图

`people.person` 保存主体和状态；`person_profile` 保存展示名、院系等资料
（缺失时 `v_self_profile` 仍返回本人行，`display_name`/`department` 为 null）；
`person_contact` 保存邮箱/电话；`person_identity` 保存规范化属性；`db_principal` 是
`role_name → person_id` 的唯一映射。`nova.users` 的写入由触发器同步到 `people.person` /
`person_profile`，所以登录路径不会出现“用户存在但 people 没记录”。`principal_for_person`
只返回 active person 且 enabled principal 的角色；它不 provisioning，也不改状态。

视图：

| 视图 | 内容 |
| --- | --- |
| `people.v_self_profile` | 自己的 username、display_name、部门等 |
| `people.v_self_contact` | 自己的联系方式 |
| `people.v_self_identity` | 自己的规范化身份属性 |

三个视图都是 `security_barrier = true`。`app_user` 只被授予这三个视图，**没有**
`people.person*`、`people.db_principal` 的任何权限。`nova_gateway` 也没有 people 基表
权限；它只能通过 `SECURITY DEFINER` 函数写身份/创建子角色。

认证相关的 `nova.nju_sessions`（CASTGC 密文）、`nova.agent_sessions`、OAuth 表、登录
state 表**永远不会**出现在 per-person 视图里；它们只属于网关和后台任务。

## 5. 初始化与授权

### Docker Compose（单机/云主机）

`db` 容器首次启动空数据目录时执行：

```text
docker/postgres/init/01-bootstrap.sh
  -> psql -f db/bootstrap.sql
       -> 创建 nova_bootstrap、nova_migrator、nova_gateway、nova_readonly、
          app_user、people_view_owner、people_provisioner
       -> 创建 nova_mcp 库、nova/people schema、默认权限
```

然后 `migrate` 一次性任务以 `nova_migrator` 执行 `db/migrations/`；`db-grants` 以
`nova_bootstrap` 执行 `db/grants.sql`。应用容器只拿 `nova_gateway`。

`db/grants.sql` 必须以 bootstrap 超级用户执行，不能以 `nova_migrator` 执行：第二次部署
时函数/视图已经属于 `people_view_owner`/`people_provisioner`，需要超级用户先收回所有权、
撤销 `PUBLIC` EXECUTE，再替换基线里的视图/`ensure_principal` 并重新授权。因此 people
对象策略 DDL 固定在 `db/grants.sql`；迁移基线只创建初始对象，不承担授权。迁移角色只做
DDL，不承担授权。

### 手工/托管 PostgreSQL

1. 用有超级用户权限的维护连接执行 `db/bootstrap.sql`，替换三个密码变量：

   ```bash
   psql "postgres://ADMIN@db:5432/postgres" \
     -v db_name=nova_mcp \
     -v migrator_password=... \
     -v gateway_password=... \
     -v readonly_password=... \
     -f db/bootstrap.sql
   ```

2. 以 `nova_migrator` 执行迁移：

   ```bash
   DATABASE_URL=postgres://nova_migrator:...@db:5432/nova_mcp \
   NOVA_DB_SSL=require npm run migrate:prod
   ```

3. 再以 bootstrap 超级用户执行授权：

   ```bash
   psql "postgres://ADMIN@db:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql
   ```

4. 应用使用：

   ```dotenv
   DATABASE_URL=postgres://nova_gateway:...@db:5432/nova_mcp
   NOVA_DB_SSL=disable          # Compose 私有 db；托管库改为 require
   NOVA_DB_AUTO_MIGRATE=false
   ```

   迁移凭证不要放进应用容器，也不要在应用启动时自动迁移。应用启动时会调用
   `assertDatabaseProvisioned` 检查 schema/视图/函数权限；缺授权会直接失败并提示重跑
   `db/grants.sql`，而不是等第一次登录才报 `permission denied`。

> `people.ensure_principal(uuid)` 会在首次登录时 `CREATE ROLE` 并授权。若管理员已把
> `people.db_principal.enabled` 设为 false，再次登录只复用角色，**不会**把它改回 true；
> 托管 PostgreSQL 若禁止 `CREATEROLE`/角色成员管理，登录会失败（失败关闭，不会退回共享
> 账号）。这类平台必须允许该函数 owner 创建角色，或由管理员预先 provisioning；上线前用
> `select people.ensure_principal('...')` 验证。

## 6. 只读角色

`nova_readonly` 只能读两个 curated 视图：

```sql
select username, status from nova.v_readonly_users;
select status, last_verified_at from nova.v_readonly_sessions;
```

它没有 `people` schema USAGE，不能读 CASTGC 密文、token/code/state 哈希、`users.identity`
原始 JSON 或 people 基表。只读凭证同样要按内部排障权限管理。

## 7. 验证

以网关身份验证隔离（事务结束自动复位）：

```sql
-- 网关自身没有视图权限：失败关闭
begin;
set local role nova_gateway;
select count(*) from people.v_self_profile;   -- ERROR: permission denied for view
rollback;

-- 选中某人后只能看到自己
begin;
set local role nova_gateway;
set local role u_0123456789abcdef0123456789abcdef;
select username, department from people.v_self_profile;
select * from people.person;                  -- ERROR: permission denied for table
rollback;
```

授权检查：

```sql
select has_table_privilege('app_user', 'people.person', 'SELECT');       -- false
select has_table_privilege('nova_gateway', 'people.person', 'SELECT');   -- false
select has_table_privilege('app_user', 'people.v_self_profile', 'SELECT'); -- true
select has_schema_privilege('nova_gateway', 'people', 'USAGE');          -- true
select has_function_privilege(
  'nova_gateway', 'people.ensure_principal(uuid)', 'EXECUTE');           -- true
select has_function_privilege(
  'nova_gateway', 'people.principal_for_person(uuid)', 'EXECUTE');       -- true
select people.principal_for_person('<active-person-uuid>');              -- u_…
```

## 8. 残留风险与运维

- **网关被攻破**：攻击者可伪装任意子角色读取所有 self 视图，并调用 provisioning 函数。
  这是代理模型的固有代价；保护网关凭证、限制容器/网络、记录 SQL 审计，比把数据库密码
  分发给每个用户更可控。
- **迁移角色被攻破**：可改表结构和数据，但不可 `CREATEROLE`，也不持有 runtime 凭证。
- **超级用户被攻破**：等同数据库全部失守；bootstrap 凭证只用于初始化/授权，平常不挂在
  应用容器里。
- **备份**：备份 `nova`/`people` schema 和 master key，但分开保存；只有数据库备份无法恢复
  CASTGC 和令牌。`app_user`/`u_…` 是集群级角色，`pg_dump` 不包含；恢复到新集群后按
  bootstrap/grants 重建基础角色，用户下次登录时 `ensure_principal` 会补建自己的子角色。
- **TLS**：云数据库用内网地址；跨网络必须 `NOVA_DB_SSL=require`，默认校验证书。不要用
  `NOVA_DB_SSL_REJECT_UNAUTHORIZED=false` 长期绕过。
- **迁移**：全新安装使用空库基线 `001_init.sql` 和 `002_managed_mcp.sql`；上线后只追加，不改已应用文件；
  `nova.schema_migrations` 有 SHA-256 校验。people 视图/函数策略由 `db/grants.sql`
  幂等替换；不要把策略 DDL 再写进基线或新迁移，否则会因 NOLOGIN owner 无法替换而失败。
- **审计**：`people` 的读取目前没有逐行审计；需要合规审计时在网关层记录“哪个 person
  角色、哪个工具、何时”，不要记录原始身份或 CASTGC。

## 9. 部署检查清单

- [ ] `db/bootstrap.sql` 只由 bootstrap 超级用户执行；应用没有该凭证。
- [ ] `db/grants.sql` 在每次迁移后以 bootstrap 超级用户重跑成功。
- [ ] `nova_gateway` 无 `people` 基表 SELECT、无 `schema_migrations`、无 DDL。
- [ ] `app_user` 只有三个 self 视图的 SELECT；`u_…` 是 `NOLOGIN`。
- [ ] `people.ensure_principal` 能创建子角色并授予 `app_user`/网关；禁用后再次登录不会
      被重新启用。
- [ ] `people.principal_for_person` 只返回 active + enabled 的角色，且 gateway 有 EXECUTE。
- [ ] 应用启动通过 `assertDatabaseProvisioned`；`NOVA_DB_AUTO_MIGRATE` 默认 `false`，
      迁移由独立任务执行。
- [ ] 数据库没有公网端口；跨网络 TLS 校验开启。
- [ ] `NOVA_MASTER_KEY` 在 secret manager/只读文件，和数据库备份分开。
- [ ] `nova_readonly` 读不到 people、CASTGC 密文和 token 哈希。

## 10. 数据面（目标）

数据面 adapter 不 import `pg`，也不拼 SQL；取数逻辑在 adapter，持久化仍只通过
`persistence/api.ts` 的端口。

- 缓存/审计若落库，新增迁移 + 端口；不要在 `src/data/` 里写 SQL。
- 缓存键必须包含 `user_id`、principal、resource、参数和 schema 版本；禁止跨用户命中。
- 审计只记录 resource、principal、状态、耗时和字节数；不记录数据正文、CASTGC、
  Cookie 或原始 token。
- 数据面的数据库账号仍使用 `nova_gateway`；不新增能读 people 基表或跨用户数据的角色。
- 登出/卸载后的缓存清理走端口，不直接 `DELETE`；短 TTL 作为兜底。

数据面落地前先读 [`data-plane.md`](./data-plane.md)。

## 曾经否决的方案

- 让所有应用共用一个能读全表的角色，简化授权。
- 把当前用户放进可变 session 变量，而不是事务内 `SET LOCAL ROLE`。
- 允许 `src/mcp`、`src/portal` 或 `src/data` 直接 import `pg`。
- 把 people 基表权限授予 `app_user` 或 `nova_gateway`。
- 为数据面缓存建立跨用户共享键，降低取数成本。
- 把审计做成记录完整响应正文，方便排障。
