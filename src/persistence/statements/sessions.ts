import { sql, type QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type { NewSessionInput, SessionRow } from '../types.js';

export function sessionStatements(q: QueryBuilder) {
  return {
    supersedeSessions(userId: string) {
      return q.update<SessionRow>(
        TABLES.sessions,
        {
          status: 'superseded',
          castgc_sealed: null,
          lease_owner: null,
          lease_until: null,
          next_check_at: null,
          backoff_until: null,
          updated_at: sql('now()'),
        },
        `user_id = $1 and status in ('active', 'expired')`,
        [userId],
      );
    },

    insertSession(input: NewSessionInput) {
      return q.insert<SessionRow>(TABLES.sessions, {
        id: input.id,
        user_id: input.userId,
        castgc_sealed: input.castgcSealed,
        castgc_fingerprint: input.castgcFingerprint,
        source: 'password',
        status: 'active',
        cookie_expires_at: input.cookieExpiresAt,
        next_check_at: input.nextCheckAt,
      });
    },

    liveSession(userId: string) {
      return q.selectOne<SessionRow>(
        TABLES.sessions,
        `user_id = $1 and status = 'active'`,
        [userId],
        { orderBy: [{ column: 'created_at', direction: 'desc' }] },
      );
    },

    latestSession(userId: string) {
      return q.selectOne<SessionRow>(TABLES.sessions, 'user_id = $1', [userId], {
        orderBy: [{ column: 'created_at', direction: 'desc' }],
      });
    },

    sessionById(sessionId: string) {
      return q.selectOne<SessionRow>(TABLES.sessions, 'id = $1', [sessionId]);
    },

    markSessionValid(sessionId: string, nextCheckAt: Date) {
      return q.update<SessionRow>(
        TABLES.sessions,
        {
          status: 'active',
          last_verified_at: sql('now()'),
          last_used_at: sql('now()'),
          last_error_code: null,
          last_error_message: null,
          failure_count: 0,
          backoff_until: null,
          next_check_at: nextCheckAt,
          lease_owner: null,
          lease_until: null,
          updated_at: sql('now()'),
        },
        `id = $1 and status in ('active', 'expired')`,
        [sessionId],
      );
    },

    markSessionInvalid(sessionId: string, code: string, message: string) {
      return q.update<SessionRow>(
        TABLES.sessions,
        {
          status: 'invalid',
          castgc_sealed: null,
          last_error_code: code,
          last_error_message: message.slice(0, 500),
          next_check_at: null,
          lease_owner: null,
          lease_until: null,
          updated_at: sql('now()'),
        },
        `id = $1 and status in ('active', 'expired')`,
        [sessionId],
      );
    },

    markSessionCheckedWithRetry(
      sessionId: string,
      owner: string,
      code: string,
      message: string,
      nextCheckAt: Date,
    ) {
      return q.update<SessionRow>(
        TABLES.sessions,
        {
          last_error_code: code,
          last_error_message: message.slice(0, 500),
          failure_count: sql('failure_count + 1'),
          next_check_at: nextCheckAt,
          backoff_until: nextCheckAt,
          lease_owner: null,
          lease_until: null,
          updated_at: sql('now()'),
        },
        'id = $1 and lease_owner = $2',
        [sessionId, owner],
      );
    },

    markSessionLoggedOut(userId: string) {
      return q.update<SessionRow>(
        TABLES.sessions,
        {
          status: 'logged_out',
          castgc_sealed: null,
          next_check_at: null,
          backoff_until: null,
          lease_owner: null,
          lease_until: null,
          updated_at: sql('now()'),
        },
        `user_id = $1 and status in ('active', 'expired')`,
        [userId],
      );
    },

    /** Lease one due session. SKIP LOCKED makes multiple replicas safe. */
    claimDueSession(owner: string, leaseSeconds: number) {
      return q.raw<SessionRow>(
        `with candidate as (
           select id
             from ${TABLES.sessions}
            where status = 'active'
              and next_check_at is not null
              and next_check_at <= now()
              and (lease_until is null or lease_until < now())
              and (backoff_until is null or backoff_until <= now())
            order by next_check_at asc
            limit 1
            for update skip locked
         )
         update ${TABLES.sessions} s
            set lease_owner = $1,
                lease_until = now() + make_interval(secs => $2),
                updated_at = now()
           from candidate c
          where s.id = c.id
          returning s.*`,
        [owner, leaseSeconds],
      );
    },

    releaseSessionLease(sessionId: string, owner: string) {
      return q.update<SessionRow>(
        TABLES.sessions,
        { lease_owner: null, lease_until: null, updated_at: sql('now()') },
        'id = $1 and lease_owner = $2',
        [sessionId, owner],
      );
    },
  };
}
