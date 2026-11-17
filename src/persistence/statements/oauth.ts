import { sql, type QueryBuilder } from '../query.js';
import { TABLES } from '../schema.js';
import type {
  NewOAuthAuthorizationCodeInput,
  NewOAuthClientInput,
  NewOAuthTokenInput,
  OAuthAuthorizationCodeRow,
  OAuthClientRow,
  OAuthClientGrantRow,
  OAuthTokenRow,
} from '../types.js';
import { authUserProjection, EXPIRED_PREDICATE } from './shared.js';

export type OAuthTokenWithUserRow = OAuthTokenRow & {
  auth_user_id: string;
  auth_username: string | null;
  auth_display_name: string | null;
};

export function oauthStatements(q: QueryBuilder) {
  return {
    insertOAuthClient(input: NewOAuthClientInput) {
      return q.insert<OAuthClientRow>(TABLES.oauthClients, {
        client_id: input.clientId,
        client_name: input.clientName,
        redirect_uris: input.redirectUris,
        grant_types: input.grantTypes,
        response_types: input.responseTypes,
        token_endpoint_auth_method: input.tokenEndpointAuthMethod,
        metadata: input.metadata,
      });
    },

    oauthClientById(clientId: string) {
      return q.selectOne<OAuthClientRow>(TABLES.oauthClients, 'client_id = $1', [clientId]);
    },

    touchOAuthClient(clientId: string) {
      return q.update<OAuthClientRow>(
        TABLES.oauthClients,
        { last_used_at: sql('now()') },
        'client_id = $1',
        [clientId],
      );
    },

    insertAuthorizationCode(input: NewOAuthAuthorizationCodeInput) {
      return q.insert<OAuthAuthorizationCodeRow>(TABLES.oauthAuthorizationCodes, {
        code_hash: input.codeHash,
        client_id: input.clientId,
        user_id: input.userId,
        redirect_uri: input.redirectUri,
        code_challenge: input.codeChallenge,
        scopes: input.scopes,
        resource: input.resource,
        expires_at: input.expiresAt,
      });
    },

    authorizationCodeByHash(hash: Buffer, clientId: string) {
      return q.selectOne<OAuthAuthorizationCodeRow>(
        TABLES.oauthAuthorizationCodes,
        'code_hash = $1 and client_id = $2 and consumed_at is null and expires_at > now()',
        [hash, clientId],
      );
    },

    consumeAuthorizationCode(input: {
      codeHash: Buffer;
      clientId: string;
      redirectUri: string | null;
    }) {
      return q.update<OAuthAuthorizationCodeRow>(
        TABLES.oauthAuthorizationCodes,
        { consumed_at: sql('now()') },
        `code_hash = $1
          and client_id = $2
          and consumed_at is null
          and expires_at > now()
          and redirect_uri = $3`,
        [input.codeHash, input.clientId, input.redirectUri],
      );
    },

    insertOAuthToken(input: NewOAuthTokenInput) {
      return q.insert<OAuthTokenRow>(TABLES.oauthTokens, {
        token_hash: input.tokenHash,
        token_type: input.tokenType,
        client_id: input.clientId,
        user_id: input.userId,
        scopes: input.scopes,
        resource: input.resource,
        expires_at: input.expiresAt,
      });
    },

    lockRefreshToken(tokenId: string) {
      return q.selectOne<{ id: string }>(
        TABLES.oauthTokens,
        `id = $1
          and token_type = 'refresh'
          and revoked_at is null
          and expires_at > now()`,
        [tokenId],
        { columns: ['id'], forUpdate: true },
      );
    },

    revokeOAuthToken(tokenId: string) {
      return q.update<OAuthTokenRow>(
        TABLES.oauthTokens,
        { revoked_at: sql('now()') },
        'id = $1',
        [tokenId],
      );
    },

    oauthTokenByHash(hash: Buffer, type: 'access' | 'refresh') {
      return q.selectOne<OAuthTokenWithUserRow>(
        TABLES.oauthTokens,
        `t.token_hash = $1
          and t.token_type = $2
          and t.revoked_at is null
          and t.expires_at > now()`,
        [hash, type],
        {
          alias: 't',
          projection: ['t.*', ...authUserProjection('u')],
          joins: [`join ${TABLES.users} u on u.id = t.user_id and u.status = 'active'`],
        },
      );
    },

    touchOAuthToken(tokenId: string) {
      return q.update<OAuthTokenRow>(
        TABLES.oauthTokens,
        { last_used_at: sql('now()') },
        'id = $1',
        [tokenId],
      );
    },

    revokeOAuthTokenByHash(hash: Buffer, clientId: string) {
      return q.update<OAuthTokenRow>(
        TABLES.oauthTokens,
        { revoked_at: sql('now()') },
        'token_hash = $1 and client_id = $2 and revoked_at is null',
        [hash, clientId],
      );
    },

    revokeOAuthTokensForUser(userId: string) {
      return q.update<OAuthTokenRow>(
        TABLES.oauthTokens,
        { revoked_at: sql('now()') },
        'user_id = $1 and revoked_at is null',
        [userId],
      );
    },

    countOAuthGrants(userId: string) {
      return q.count(
        TABLES.oauthTokens,
        'user_id = $1 and revoked_at is null and expires_at > now()',
        [userId],
        'client_id',
      );
    },

    oauthClientGrantsForUser(userId: string) {
      return q.raw<OAuthClientGrantRow>(
        `select t.client_id,
                c.client_name,
                min(t.created_at) as first_granted_at,
                max(t.last_used_at) as last_used_at
           from ${TABLES.oauthTokens} t
           join ${TABLES.oauthClients} c on c.client_id = t.client_id
          where t.user_id = $1
            and t.revoked_at is null
            and t.expires_at > now()
          group by t.client_id, c.client_name
          order by max(t.last_used_at) desc nulls last, t.client_id`,
        [userId],
      );
    },

    deleteExpiredAuthorizationCodes(graceSeconds: number) {
      return q.remove(TABLES.oauthAuthorizationCodes, EXPIRED_PREDICATE, [graceSeconds]);
    },

    deleteExpiredOAuthTokens(graceSeconds: number) {
      return q.remove(TABLES.oauthTokens, EXPIRED_PREDICATE, [graceSeconds]);
    },

    deleteOrphanOAuthClients() {
      return q.raw(
        `delete from ${TABLES.oauthClients} c
          where coalesce(c.last_used_at, c.created_at)
                < now() - interval '30 days'
            and not exists (
              select 1 from ${TABLES.oauthTokens} t
               where t.client_id = c.client_id
                 and t.revoked_at is null
                 and t.expires_at > now()
            )
            and not exists (
              select 1 from ${TABLES.oauthAuthorizationCodes} a
               where a.client_id = c.client_id
                 and a.consumed_at is null
                 and a.expires_at > now()
            )`,
      );
    },
  };
}
