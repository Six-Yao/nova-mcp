import { sql, type QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type {
  AgentLoginRequestRow,
  AgentRow,
  AgentSessionRow,
  NewAgentLoginRequestInput,
  NewAgentSessionInput,
} from '../types.js';
import { authUserProjection, EXPIRED_PREDICATE } from './shared.js';

export type AgentSessionWithUserRow = AgentSessionRow & {
  auth_user_id: string | null;
  auth_username: string | null;
  auth_display_name: string | null;
};

export interface AgentLoginRequestWithSessionRow {
  expires_at: Date;
  session_id: string;
  agent_id: string | null;
  client_name: string | null;
  client_version: string | null;
}

export function agentStatements(q: QueryBuilder) {
  return {
    insertAgentSession(input: NewAgentSessionInput) {
      return q.insert<AgentSessionRow>(TABLES.agentSessions, {
        session_hash: input.sessionHash,
        user_id: input.userId,
        client_name: input.clientName,
        client_version: input.clientVersion,
        user_agent: input.userAgent,
        ip_hash: input.ipHash,
        expires_at: input.expiresAt,
      });
    },

    findAgentSessionByHash(hash: Buffer) {
      return q.selectOne<AgentSessionWithUserRow>(
        TABLES.agentSessions,
        `s.session_hash = $1
          and s.revoked_at is null
          and s.expires_at > now()`,
        [hash],
        {
          alias: 's',
          projection: ['s.*', ...authUserProjection('u')],
          joins: [
            `left join ${TABLES.users} u
               on u.id = s.user_id and u.status = 'active'`,
          ],
        },
      );
    },

    activeAgentSessionById(sessionId: string) {
      return q.selectOne<AgentSessionRow>(
        TABLES.agentSessions,
        'id = $1 and revoked_at is null and expires_at > now()',
        [sessionId],
      );
    },

    touchAgentSession(sessionId: string) {
      return q.update<AgentSessionRow>(
        TABLES.agentSessions,
        { last_seen_at: sql('now()') },
        'id = $1',
        [sessionId],
      );
    },

    bindAgentSessionUser(sessionId: string, userId: string, agentId: string) {
      return q.update<AgentSessionRow>(
        TABLES.agentSessions,
        {
          user_id: userId,
          agent_id: agentId,
          logged_out_at: null,
          last_seen_at: sql('now()'),
        },
        `id = $1
          and revoked_at is null
          and expires_at > now()
          and (user_id is null or user_id = $2)`,
        [sessionId, userId],
      );
    },

    activeAgentByName(userId: string, name: string) {
      return q.selectOne<AgentRow>(
        TABLES.agents,
        `user_id = $1 and lower(name) = lower($2) and revoked_at is null`,
        [userId, name],
      );
    },

    insertAgent(userId: string, name: string) {
      return q.insert<AgentRow>(TABLES.agents, {
        user_id: userId,
        name,
      });
    },

    touchAgent(agentId: string) {
      return q.update<AgentRow>(
        TABLES.agents,
        { last_seen_at: sql('now()') },
        'id = $1 and revoked_at is null',
        [agentId],
      );
    },

    activeAgentsForUser(userId: string) {
      return q.select<AgentRow>(
        TABLES.agents,
        'user_id = $1 and revoked_at is null',
        [userId],
        {
          orderBy: [
            { column: 'last_seen_at', direction: 'desc' },
            { column: 'created_at', direction: 'desc' },
          ],
        },
      );
    },

    activeAgentForUser(userId: string, agentId: string) {
      return q.selectOne<AgentRow>(
        TABLES.agents,
        'id = $1 and user_id = $2 and revoked_at is null',
        [agentId, userId],
      );
    },

    clearAgentLoginRequestsForUser(userId: string) {
      return q.raw(
        `update ${TABLES.agentLoginRequests} r
            set consumed_at = now()
           from ${TABLES.agentSessions} s
          where s.id = r.agent_session_id
            and s.user_id = $1
            and r.consumed_at is null`,
        [userId],
      );
    },

    clearAgentSessionsForUser(userId: string) {
      return q.update<AgentSessionRow>(
        TABLES.agentSessions,
        {
          user_id: null,
          agent_id: null,
          logged_out_at: sql('now()'),
          last_seen_at: sql('now()'),
        },
        'user_id = $1 and revoked_at is null',
        [userId],
      );
    },

    revokeAgentSession(sessionId: string) {
      return q.update<AgentSessionRow>(
        TABLES.agentSessions,
        { revoked_at: sql('now()') },
        'id = $1 and revoked_at is null',
        [sessionId],
      );
    },

    countAgentSessions(userId: string) {
      return q.count(
        TABLES.agentSessions,
        'user_id = $1 and revoked_at is null and expires_at > now()',
        [userId],
      );
    },

    lockAgentSession(sessionId: string) {
      return q.select<{ id: string }>(
        TABLES.agentSessions,
        'id = $1 and revoked_at is null and expires_at > now()',
        [sessionId],
        { columns: ['id'], forUpdate: true },
      );
    },

    consumeAgentLoginRequests(sessionId: string) {
      return q.update<AgentLoginRequestRow>(
        TABLES.agentLoginRequests,
        { consumed_at: sql('now()') },
        'agent_session_id = $1 and consumed_at is null',
        [sessionId],
      );
    },

    insertAgentLoginRequest(input: NewAgentLoginRequestInput) {
      return q.insert<AgentLoginRequestRow>(TABLES.agentLoginRequests, {
        agent_session_id: input.agentSessionId,
        state_hash: input.stateHash,
        expires_at: input.expiresAt,
        ip_hash: input.ipHash,
        user_agent: input.userAgent,
      });
    },

    findAgentLoginRequestByStateHash(hash: Buffer) {
      return q.selectOne<AgentLoginRequestWithSessionRow>(
        TABLES.agentLoginRequests,
        `r.state_hash = $1
          and r.consumed_at is null
          and r.expires_at > now()
          and s.revoked_at is null
          and s.expires_at > now()`,
        [hash],
        {
          alias: 'r',
          projection: [
            'r.expires_at',
            's.id as session_id',
            's.agent_id',
            's.client_name',
            's.client_version',
          ],
          joins: [`join ${TABLES.agentSessions} s on s.id = r.agent_session_id`],
        },
      );
    },

    claimAgentLoginRequest(hash: Buffer) {
      return q.raw<AgentLoginRequestRow>(
        `with candidate as (
           select r.id
             from ${TABLES.agentLoginRequests} r
             join ${TABLES.agentSessions} s on s.id = r.agent_session_id
            where r.state_hash = $1
              and r.consumed_at is null
              and r.expires_at > now()
              and s.revoked_at is null
              and s.expires_at > now()
            for update of r
         )
         update ${TABLES.agentLoginRequests} r
            set consumed_at = now()
           from candidate c
          where r.id = c.id
          returning r.*`,
        [hash],
      );
    },

    releaseAgentLogin(hash: Buffer) {
      return q.raw<AgentLoginRequestRow>(
        `update ${TABLES.agentLoginRequests} r
            set consumed_at = null
           from ${TABLES.agentSessions} s
          where s.id = r.agent_session_id
            and r.state_hash = $1
            and r.consumed_at is not null
            and r.expires_at > now()
            and s.user_id is null
            and s.revoked_at is null`,
        [hash],
      );
    },

    deleteExpiredAgentLoginRequests(graceSeconds: number) {
      return q.remove(TABLES.agentLoginRequests, EXPIRED_PREDICATE, [graceSeconds]);
    },

    deleteExpiredAgentSessions(graceSeconds: number) {
      return q.remove(TABLES.agentSessions, EXPIRED_PREDICATE, [graceSeconds]);
    },
  };
}
