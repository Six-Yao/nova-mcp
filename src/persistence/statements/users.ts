import { sql, type QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type { UserRow } from '../types.js';

export function userStatements(q: QueryBuilder) {
  return {
    activeUserById(id: string) {
      return q.selectOne<UserRow>(TABLES.users, 'id = $1 and status = $2', [id, 'active']);
    },

    activeUserByUsername(username: string) {
      return q.selectOne<UserRow>(
        TABLES.users,
        'lower(username) = lower($1) and status = $2',
        [username, 'active'],
      );
    },

    /** Lazily create the user on first successful CAS login. */
    upsertUser(
      username: string,
      displayName: string | null,
      identity: Record<string, string | string[]>,
    ) {
      return q.raw<UserRow>(
        `insert into ${TABLES.users}
           (username, display_name, identity, identity_fetched_at, last_seen_at)
         values ($1, $2, $3::jsonb, now(), now())
         on conflict (lower(username)) do update
           set identity = excluded.identity,
               identity_fetched_at = now(),
               last_seen_at = now(),
               display_name = coalesce(excluded.display_name, ${TABLES.users}.display_name),
               updated_at = now()
         returning *`,
        [username, displayName, identity],
      );
    },

    updateUserIdentity(
      userId: string,
      identity: Record<string, string | string[]>,
      displayName: string | null,
    ) {
      return q.raw<UserRow>(
        `update ${TABLES.users}
            set identity = $2::jsonb,
                identity_fetched_at = now(),
                display_name = coalesce($3, display_name),
                last_seen_at = now(),
                updated_at = now()
          where id = $1
          returning *`,
        [userId, JSON.stringify(identity), displayName],
      );
    },

    touchUser(userId: string) {
      return q.update<UserRow>(
        TABLES.users,
        { last_seen_at: sql('now()'), updated_at: sql('now()') },
        'id = $1',
        [userId],
      );
    },

    userIdentity(userId: string) {
      return q.selectOne<{ identity: Record<string, string | string[]> }>(
        TABLES.users,
        'id = $1',
        [userId],
        { columns: ['identity'] },
      );
    },

    /** Serialize concurrent first logins for one user. */
    lockUser(userId: string) {
      return q.select<{ id: string }>(TABLES.users, 'id = $1', [userId], {
        columns: ['id'],
        forUpdate: true,
      });
    },
  };
}
