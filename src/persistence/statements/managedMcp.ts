import { sql, type QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type {
  ManagedMcpInstallationRow,
  ManagedMcpRow,
  ManagedMcpSessionRow,
  NewManagedMcpInput,
  NewManagedMcpInstallationInput,
  NewManagedMcpSessionInput,
} from '../types.js';
import { EXPIRED_PREDICATE } from './shared.js';

export interface ManagedInstallationWithMcpRow extends ManagedMcpInstallationRow {
  mcp_slug: string;
  mcp_name: string;
  mcp_description: string;
}

export function managedMcpStatements(q: QueryBuilder) {
  return {
    upsertManagedMcp(input: NewManagedMcpInput) {
      return q.raw<ManagedMcpRow>(
        `insert into ${TABLES.managedMcps}
           (slug, name, description, audience, upstream_url, allowed_scopes,
            required_attributes, status)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         on conflict (slug) do update
            set name = excluded.name,
                description = excluded.description,
                audience = excluded.audience,
                upstream_url = excluded.upstream_url,
                allowed_scopes = excluded.allowed_scopes,
                required_attributes = excluded.required_attributes,
                status = excluded.status,
                updated_at = now()
         returning *`,
        [
          input.slug,
          input.name,
          input.description,
          input.audience,
          input.upstreamUrl,
          input.allowedScopes,
          JSON.stringify(input.requiredAttributes),
          input.status,
        ],
      );
    },

    publishedManagedMcps() {
      return q.select<ManagedMcpRow>(
        TABLES.managedMcps,
        `status = 'published'`,
        [],
        { orderBy: [{ column: 'name' }, { column: 'slug' }] },
      );
    },

    managedMcpBySlug(slug: string) {
      return q.selectOne<ManagedMcpRow>(TABLES.managedMcps, 'slug = $1', [slug]);
    },

    managedMcpByAudience(audience: string) {
      return q.selectOne<ManagedMcpRow>(TABLES.managedMcps, 'audience = $1', [audience]);
    },

    activeInstallation(
      managedMcpId: string,
      principalKind: string,
      principalId: string,
      userId: string,
    ) {
      return q.selectOne<ManagedMcpInstallationRow>(
        TABLES.managedMcpInstallations,
        `managed_mcp_id = $1
          and principal_kind = $2
          and principal_id = $3
          and user_id = $4
          and revoked_at is null`,
        [managedMcpId, principalKind, principalId, userId],
      );
    },

    installationsForUser(userId: string) {
      return q.raw<ManagedInstallationWithMcpRow>(
        `select i.*, m.slug as mcp_slug, m.name as mcp_name,
                m.description as mcp_description
           from ${TABLES.managedMcpInstallations} i
           join ${TABLES.managedMcps} m on m.id = i.managed_mcp_id
          where i.user_id = $1
            and i.revoked_at is null
          order by m.name, m.slug, i.principal_kind, i.principal_id`,
        [userId],
      );
    },

    upsertInstallation(input: NewManagedMcpInstallationInput) {
      return q.raw<ManagedMcpInstallationRow>(
        `insert into ${TABLES.managedMcpInstallations}
           (managed_mcp_id, user_id, principal_kind, principal_id, scopes)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id, managed_mcp_id, principal_kind, principal_id)
           where revoked_at is null
           do update set scopes = excluded.scopes,
                         installed_at = now(),
                         revoked_at = null
         returning *`,
        [
          input.managedMcpId,
          input.userId,
          input.principalKind,
          input.principalId,
          input.scopes,
        ],
      );
    },

    revokeInstallation(
      managedMcpId: string,
      principalKind: string,
      principalId: string,
      userId: string,
    ) {
      return q.update<ManagedMcpInstallationRow>(
        TABLES.managedMcpInstallations,
        { revoked_at: sql('now()') },
        `managed_mcp_id = $1
          and principal_kind = $2
          and principal_id = $3
          and user_id = $4
          and revoked_at is null`,
        [managedMcpId, principalKind, principalId, userId],
      );
    },

    insertManagedSession(input: NewManagedMcpSessionInput) {
      return q.insert<ManagedMcpSessionRow>(TABLES.managedMcpSessions, {
        id: input.id,
        token_hash: input.tokenHash,
        managed_mcp_id: input.managedMcpId,
        user_id: input.userId,
        agent_session_id: input.agentSessionId,
        oauth_client_id: input.oauthClientId,
        principal_kind: input.principalKind,
        principal_id: input.principalId,
        upstream_session_sealed: input.upstreamSessionSealed,
        expires_at: input.expiresAt,
      });
    },

    managedSessionByHash(hash: Buffer, managedMcpId: string) {
      return q.selectOne<ManagedMcpSessionRow>(
        TABLES.managedMcpSessions,
        `token_hash = $1
          and managed_mcp_id = $2
          and expires_at > now()`,
        [hash, managedMcpId],
      );
    },

    touchManagedSession(sessionId: string) {
      return q.update<ManagedMcpSessionRow>(
        TABLES.managedMcpSessions,
        { last_used_at: sql('now()') },
        'id = $1 and expires_at > now()',
        [sessionId],
      );
    },

    updateManagedSessionUpstream(sessionId: string, sealed: string | null) {
      return q.update<ManagedMcpSessionRow>(
        TABLES.managedMcpSessions,
        {
          upstream_session_sealed: sealed,
          last_used_at: sql('now()'),
        },
        'id = $1 and expires_at > now()',
        [sessionId],
      );
    },

    deleteManagedSessionByHash(hash: Buffer, managedMcpId: string) {
      return q.remove(
        TABLES.managedMcpSessions,
        'token_hash = $1 and managed_mcp_id = $2',
        [hash, managedMcpId],
      );
    },

    deleteManagedSessionsForAgentSession(agentSessionId: string) {
      return q.remove(
        TABLES.managedMcpSessions,
        'agent_session_id = $1',
        [agentSessionId],
      );
    },

    deleteManagedSessionsForPrincipal(
      managedMcpId: string,
      principalKind: string,
      principalId: string,
      userId: string,
    ) {
      return q.remove(
        TABLES.managedMcpSessions,
        `managed_mcp_id = $1
          and principal_kind = $2
          and principal_id = $3
          and user_id = $4`,
        [managedMcpId, principalKind, principalId, userId],
      );
    },

    deleteExpiredManagedSessions(graceSeconds: number) {
      return q.remove(TABLES.managedMcpSessions, EXPIRED_PREDICATE, [graceSeconds]);
    },
  };
}
