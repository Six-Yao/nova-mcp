import { randomUUID } from 'node:crypto';
import type {
  AgentSessionRef,
  AppConfig,
  AssertionSigner,
  AuthContext,
  Logger,
  OAuthGrantAdmin,
  SecretBox,
  UserSummary,
} from '../core/api.js';
import {
  NovaError,
  TokenManager,
  castgcAad,
  fingerprint,
  isNovaError,
  toPublicError,
} from '../core/api.js';
import type { AuthStore, SessionRecord, UserRecord } from '../persistence/api.js';
import type { NjuCasClient } from './cas/client.js';
import type { CasIdentity, CasLoginResult } from './cas/types.js';
import { hasActiveSession as hasLiveNjuSession } from './sessionState.js';
import {
  toAgentSessionRef,
  toSessionView,
  toUserView,
  type AgentLoginLookup,
  type AgentLoginPageInfo,
  type AgentLoginResult,
  type AgentLoginStart,
  type AssertionOutcome,
  type LoginOutcome,
  type LogoutOutcome,
  type McpConfigView,
  type StatusReport,
  type VerifyOutcome,
  type WhoamiOutcome,
} from './types.js';

const AGENT_LOGIN_TTL_SECONDS = 10 * 60;
const AUTH_REQUIRED_MESSAGE =
  'This request is not authenticated. Call nju_login to sign in with Nanjing University CAS.';

export interface SessionServiceOptions {
  config: AppConfig;
  store: AuthStore;
  cas: NjuCasClient;
  tokens: TokenManager;
  secrets: SecretBox;
  signer: AssertionSigner;
  logger: Logger;
  oauth?: OAuthGrantAdmin;
}

export class SessionService {
  private readonly config: AppConfig;
  private readonly store: AuthStore;
  private readonly cas: NjuCasClient;
  private readonly tokens: TokenManager;
  private readonly secrets: SecretBox;
  private readonly signer: AssertionSigner;
  private readonly logger: Logger;
  private readonly oauth: OAuthGrantAdmin | null;

  constructor(options: SessionServiceOptions) {
    this.config = options.config;
    this.store = options.store;
    this.cas = options.cas;
    this.tokens = options.tokens;
    this.secrets = options.secrets;
    this.signer = options.signer;
    this.logger = options.logger;
    this.oauth = options.oauth ?? null;
  }

  get assertionIssuer(): string {
    return this.config.auth.assertionIssuer;
  }

  get jwks(): ReturnType<AssertionSigner['jwks']> {
    return this.signer.jwks();
  }

  loginUrl(): string {
    return `${this.config.portal.publicBaseUrl}/login`;
  }

  ipHash(ip: string): string {
    return this.tokens.ipHash(ip);
  }

  /**
   * Open a transport session for one Agent. The raw value is returned exactly
   * once and becomes the Mcp-Session-Id; only its keyed hash is persisted.
   */
  async openAgentSession(input: {
    userId?: string | null;
    clientName?: string | null;
    clientVersion?: string | null;
    userAgent?: string | null;
    ipHash?: string | null;
  }): Promise<{ raw: string; session: AgentSessionRef }> {
    const material = this.tokens.generateAgentSession();
    const session = await this.store.createAgentSession({
      userId: input.userId ?? null,
      sessionHash: material.hash,
      clientName: cleanOptional(input.clientName, 200),
      clientVersion: cleanOptional(input.clientVersion, 200),
      userAgent: cleanOptional(input.userAgent, 1000),
      ipHash: input.ipHash ?? null,
      expiresAt: new Date(Date.now() + this.config.auth.agentSessionTtlSeconds * 1000),
    });
    return { raw: material.raw, session };
  }

  async resolveAgentSession(
    raw: string,
  ): Promise<{ session: AgentSessionRef; user: UserSummary | null } | null> {
    if (!TokenManager.isAgentSession(raw)) return null;
    const found = await this.store.findAgentSessionByHash(this.tokens.hash(raw));
    if (!found) return null;
    await this.store.touchAgentSession(found.session.id);
    if (found.user) await this.store.touchUser(found.user.id);
    return { session: toAgentSessionRef(found.session), user: found.user };
  }

  async bindAgentSessionUser(
    sessionId: string,
    userId: string,
  ): Promise<AgentSessionRef | null> {
    const bound = await this.store.bindAgentSessionUser(sessionId, userId);
    if (!bound) return null;
    await this.store.touchUser(userId);
    return toAgentSessionRef(bound);
  }

  async closeAgentSession(session: AgentSessionRef): Promise<void> {
    await this.store.revokeAgentSession(session.id);
  }

  /**
   * Start browser login for one Agent. The state is one-time, expires in ten
   * minutes, and is bound to this transport session; no credential or token
   * ever passes through the model.
   */
  async createAgentLogin(
    session: AgentSessionRef,
    meta: { ipHash?: string | null; userAgent?: string | null } = {},
  ): Promise<AgentLoginStart> {
    const state = this.tokens.generateLoginState();
    const expiresAt = new Date(Date.now() + AGENT_LOGIN_TTL_SECONDS * 1000);
    await this.store.createAgentLoginRequest({
      agentSessionId: session.id,
      stateHash: state.hash,
      expiresAt,
      ipHash: meta.ipHash ?? null,
      userAgent: cleanOptional(meta.userAgent, 1000),
    });
    return {
      url: `${this.config.portal.publicBaseUrl}/agent-login?state=${encodeURIComponent(state.raw)}`,
      expiresAt: expiresAt.toISOString(),
      clientName: session.client_name,
    };
  }

  async findAgentLogin(state: string): Promise<AgentLoginLookup | null> {
    if (!TokenManager.isLoginState(state)) return null;
    const found = await this.store.findAgentLoginRequestByStateHash(this.tokens.hash(state));
    if (!found) return null;
    await this.store.touchAgentSession(found.session.id);
    return {
      agentSessionId: found.session.id,
      clientName: found.session.client_name,
      clientVersion: found.session.client_version,
      expiresAt: found.request.expires_at.toISOString(),
    };
  }

  agentLoginPageInfo(login: AgentLoginLookup): AgentLoginPageInfo {
    return {
      clientName: login.clientName,
      clientVersion: login.clientVersion,
      expiresAt: login.expiresAt,
    };
  }

  async completeAgentLogin(
    state: string,
    username: string,
    password: string,
    meta: { ipHash?: string | null; userAgent?: string | null } = {},
  ): Promise<AgentLoginResult> {
    const stateHash = this.tokens.hash(state);
    const pending = await this.store.claimAgentLogin(stateHash);
    if (!pending) {
      throw new NovaError('AUTH_REQUIRED', '登录链接已失效或已被使用，请回到 Agent 重新调用 nju_login。');
    }
    try {
      const outcome = await this.login(username, password, meta);
      const bound = await this.bindAgentSessionUser(pending.session.id, outcome.user.id);
      if (!bound) {
        throw new NovaError('AUTH_REQUIRED', '登录链接对应的 Agent 已失效，请重新调用 nju_login。');
      }
      await this.record('agent_login', 'ok', {
        userId: outcome.user.id,
        agentSessionId: bound.id,
        ipHash: meta.ipHash,
        userAgent: meta.userAgent,
        detail: { clientName: bound.client_name },
      });
      return {
        user: outcome.user,
        session: outcome.session,
        agentSessionId: bound.id,
      };
    } catch (error) {
      await this.store.releaseAgentLogin(stateHash).catch((releaseError: unknown) => {
        this.logger.warn('Could not release agent login claim', { error: releaseError });
      });
      throw error;
    }
  }

  async purgeExpiredAgentSessions(): Promise<{ sessions: number; loginRequests: number }> {
    return this.store.deleteExpiredAgentSessions();
  }

  /** True only when the account can currently use its saved NJU session. */
  async hasActiveSession(userId: string): Promise<boolean> {
    return hasLiveNjuSession(this.store, userId);
  }

  async status(context: AuthContext): Promise<StatusReport> {
    return this.statusForUser(context.user.id);
  }

  async statusForUser(userId: string): Promise<StatusReport> {
    const user = await this.requireUserById(userId);
    const session = (await this.store.getLiveSession(user.id)) ?? (await this.store.getLatestSession(user.id));
    const [agentSessionCount, oauthGrantCount] = await Promise.all([
      this.store.countAgentSessions(user.id),
      this.oauth ? this.oauth.countGrants(user.id) : Promise.resolve(0),
    ]);
    return {
      user: toUserView(user),
      session: session ? toSessionView(session) : null,
      agentSessionCount,
      oauthGrantCount,
      mcp: this.mcpConfig(),
    };
  }

  async login(
    username: string,
    password: string,
    meta: { ipHash?: string | null; userAgent?: string | null } = {},
  ): Promise<LoginOutcome> {
    const normalizedUsername = username.trim();
    if (!normalizedUsername) throw new NovaError('INVALID_INPUT', 'NJU username is required.');
    if (!password) throw new NovaError('INVALID_INPUT', 'NJU password is required.');

    let result: CasLoginResult;
    try {
      result = await this.cas.login({ username: normalizedUsername, password, service: this.config.cas.service });
    } catch (error) {
      if (isNovaError(error)) {
        await this.record('nju_login', 'error', {
          userId: null,
          ipHash: meta.ipHash,
          userAgent: meta.userAgent,
          detail: { code: error.code },
        });
      }
      throw error;
    }

    const identity = await this.resolveIdentity(result);
    if (!identity || !identity.username.trim()) {
      throw new NovaError('CAS_LOGIN_FAILED', 'NJU CAS accepted the login but did not release an identity.');
    }

    const displayName = displayNameFromIdentity(identity.attributes);
    const user = await this.store.upsertUser(identity.username, displayName, identity.attributes);

    const sessionId = randomUUID();
    const sealed = this.secrets.seal(
      result.castgc,
      castgcAad(sessionId),
    );
    const nextCheckAt = this.nextCheckAt();
    const session = await this.store.createSession({
      id: sessionId,
      userId: user.id,
      castgcSealed: sealed,
      castgcFingerprint: fingerprint(result.castgc),
      cookieExpiresAt: result.cookieExpiresAt ?? null,
      nextCheckAt,
    });

    await this.record('nju_login', 'ok', {
      userId: user.id,
      sessionId: session.id,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent,
      detail: { username: user.username },
    });

    return {
      user: toUserView(user),
      session: toSessionView(session),
      mcp: this.mcpConfig(),
    };
  }

  async verify(context: AuthContext): Promise<VerifyOutcome> {
    const outcome = await this.verifyForUser(context.user.id);
    if (!outcome.valid && context.agentSession) {
      const login = await this.createAgentLogin(context.agentSession);
      outcome.loginUrl = login.url;
    }
    return outcome;
  }

  async verifyForUser(userId: string): Promise<VerifyOutcome> {
    const user = await this.requireUserById(userId);
    const session = await this.store.getLiveSession(user.id);
    if (!session) throw new NovaError('NO_ACTIVE_SESSION', 'No NJU session exists. Sign in first.');

    const outcome = await this.checkSession(session, { updateUser: true });
    if (outcome.kind === 'valid' || outcome.kind === 'invalid') {
      if (outcome.kind === 'valid') {
        await this.store.markSessionValid(session.id, this.nextCheckAt());
      }
      const current = (await this.store.getSession(session.id)) ?? outcome.session;
      return {
        valid: outcome.kind === 'valid',
        user: toUserView(outcome.kind === 'valid' ? outcome.user : user),
        session: toSessionView(current),
        loginUrl: outcome.kind === 'valid' ? null : this.loginUrl(),
      };
    }
    throw new NovaError('CAS_UNREACHABLE', outcome.message, { retryable: true });
  }

  async whoami(context: AuthContext): Promise<WhoamiOutcome> {
    const user = await this.requireUser(context);
    const session = await this.store.getLiveSession(user.id);
    if (!session || !session.castgc_sealed) {
      throw new NovaError('NO_ACTIVE_SESSION', 'No NJU session exists. Sign in first.');
    }
    const identity = await this.cas.identify(
      this.secrets.open(session.castgc_sealed, castgcAad(session.id)),
      this.config.cas.service,
    );
    if (!identity) {
      await this.store.markSessionInvalid(session.id, 'CAS_CASTGC_INVALID', 'CASTGC is no longer accepted by CAS.');
      throw new NovaError('CAS_CASTGC_INVALID', 'The NJU session is no longer valid. Sign in again.');
    }
    const displayName = displayNameFromIdentity(identity.attributes);
    const updated = await this.store.updateIdentity(user.id, identity.attributes, displayName);
    await this.store.markSessionValid(session.id, this.nextCheckAt());
    return { user: toUserView(updated), identity: identity.attributes };
  }

  async logout(context: AuthContext): Promise<LogoutOutcome> {
    return this.logoutForUser(context.user.id);
  }

  /**
   * Account-level logout. It clears the NJU session, every Agent binding and
   * every OAuth grant, so no later request can recover identity from a previous
   * login. Agent transports remain usable for a fresh nju_login.
   */
  async logoutForUser(userId: string): Promise<LogoutOutcome> {
    const user = await this.requireUserById(userId);
    const session = await this.store.getLiveSession(user.id);
    let casNotified = false;
    if (session?.castgc_sealed) {
      try {
        await this.cas.logout(
          this.secrets.open(session.castgc_sealed, castgcAad(session.id)),
          this.config.cas.service,
        );
        casNotified = true;
      } catch (error) {
        this.logger.warn('CAS logout failed; clearing local session anyway', { error });
      }
    }

    if (session) await this.store.markSessionLoggedOut(user.id);
    await this.store.clearAgentLoginRequestsForUser(user.id);
    const clearedAgentSessions = await this.store.clearAgentSessionsForUser(user.id);
    const revokedOAuthGrants = this.oauth ? await this.oauth.revokeForUser(user.id) : 0;
    await this.record('nju_logout', 'ok', {
      userId: user.id,
      ...(session ? { sessionId: session.id } : {}),
      detail: { casNotified, clearedAgentSessions, revokedOAuthGrants },
    });
    return {
      loggedOut: Boolean(session) || clearedAgentSessions > 0 || revokedOAuthGrants > 0,
      casNotified,
      clearedAgentSessions,
      revokedOAuthGrants,
    };
  }

  async assertion(
    context: AuthContext,
    input: { audience: string; scopes?: string[]; ttlSeconds?: number },
  ): Promise<AssertionOutcome> {
    const user = await this.requireUser(context);
    const session = await this.store.getLiveSession(user.id);
    if (!session || session.status !== 'active') {
      throw new NovaError('NO_ACTIVE_SESSION', 'No active NJU session exists. Verify or sign in first.');
    }
    const audience = input.audience.trim();
    if (!audience) throw new NovaError('INVALID_INPUT', 'audience is required.');
    if (audience.length > 200) throw new NovaError('INVALID_INPUT', 'audience is too long.');

    const scopes = input.scopes ?? [];
    if (
      !Array.isArray(scopes) ||
      scopes.length > 32 ||
      scopes.some(
        (scope) => typeof scope !== 'string' || !/^[a-z][a-z0-9:_-]{0,63}$/i.test(scope),
      )
    ) {
      throw new NovaError('INVALID_INPUT', 'scopes must be at most 32 short scope identifiers.');
    }
    const ttlSeconds = input.ttlSeconds ?? 300;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
      throw new NovaError('INVALID_INPUT', 'ttlSeconds must be between 60 and 3600.');
    }

    const agentId =
      context.agentSession?.id ??
      (context.oauthClientId ? `oauth:${context.oauthClientId}` : null);
    if (!agentId) {
      throw new NovaError('AUTH_REQUIRED', 'The request has no Agent session or OAuth client identity.');
    }

    const assertion = this.signer.sign({
      issuer: this.config.auth.assertionIssuer,
      subject: user.id,
      audience,
      scopes,
      agentId,
      njuSubject: user.username ?? null,
      authTime: session.issued_at,
      ttlSeconds,
    });
    await this.record('identity_assertion', 'ok', {
      userId: user.id,
      agentSessionId: context.agentSession?.id ?? null,
      sessionId: session.id,
      detail: { audience, scopes },
    });

    return {
      assertion: assertion.assertion,
      expiresAt: assertion.expiresAt.toISOString(),
      keyId: assertion.keyId,
      audience,
      scopes,
    };
  }

  /**
   * Used by the keepalive scheduler. It never throws for transient CAS errors;
   * it records a retry with exponential backoff in the session row.
   */
  async refreshSession(session: SessionRecord, owner: string): Promise<'valid' | 'invalid' | 'retry'> {
    let result: 'valid' | 'invalid' | 'retry' = 'retry';
    try {
      const outcome = await this.checkSession(session, { updateUser: false });
      if (outcome.kind === 'valid') {
        await this.store.markSessionValid(session.id, this.nextCheckAt());
        result = 'valid';
      } else if (outcome.kind === 'invalid') {
        result = 'invalid';
      } else {
        const exponent = Math.min(session.failure_count, 6);
        const delay =
          Math.min(
            this.config.keepalive.backoffMaxSeconds,
            this.config.keepalive.backoffBaseSeconds * 2 ** exponent,
          ) +
          Math.floor(Math.random() * 30);
        await this.store.markSessionCheckedWithRetry(
          session.id,
          owner,
          'CAS_UNREACHABLE',
          outcome.message,
          new Date(Date.now() + delay * 1000),
        );
      }
    } catch (error) {
      this.logger.warn('Session refresh crashed', { sessionId: session.id, error });
      // Do not leave next_check_at in the past after an unexpected failure:
      // otherwise every scheduler tick retries the same session immediately.
      const exponent = Math.min(session.failure_count, 6);
      const delay =
        Math.min(
          this.config.keepalive.backoffMaxSeconds,
          this.config.keepalive.backoffBaseSeconds * 2 ** exponent,
        ) + Math.floor(Math.random() * 30);
      const message = error instanceof Error ? error.message : String(error);
      await this.store.markSessionCheckedWithRetry(
          session.id,
          owner,
          'REFRESH_ERROR',
          message,
          new Date(Date.now() + delay * 1000),
        )
        .catch((recordError: unknown) => {
          this.logger.warn('Could not schedule session retry', { sessionId: session.id, error: recordError });
        });
    } finally {
      await this.store.releaseSessionLease(session.id, owner).catch((error: unknown) => {
        this.logger.warn('Could not release session lease', { sessionId: session.id, error });
      });
    }
    return result;
  }

  async record(
    eventType: string,
    outcome: 'ok' | 'error' | 'info',
    input: {
      userId?: string | null;
      agentSessionId?: string | null;
      sessionId?: string | null;
      ipHash?: string | null;
      userAgent?: string | null;
      detail?: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.store.recordEvent({
        eventType,
        outcome,
        userId: input.userId ?? null,
        agentSessionId: input.agentSessionId ?? null,
        sessionId: input.sessionId ?? null,
        ipHash: input.ipHash ?? null,
        userAgent: input.userAgent ?? null,
        detail: input.detail ?? {},
      });
    } catch (error) {
      this.logger.warn('Could not write audit event', { eventType, error });
    }
  }

  private async resolveIdentity(result: CasLoginResult): Promise<CasIdentity | undefined> {
    if (result.ticket) {
      const ticket = await this.cas.validateTicket(result.ticket, result.service);
      if (ticket.status === 'valid') {
        return { username: ticket.username, attributes: ticket.attributes };
      }
    }
    return this.cas.identify(result.castgc, result.service);
  }

  private async checkSession(
    session: SessionRecord,
    options: { updateUser: boolean },
  ): Promise<
    | { kind: 'valid'; session: SessionRecord; user: UserRecord }
    | { kind: 'invalid'; session: SessionRecord }
    | { kind: 'transient'; message: string }
  > {
    if (!session.castgc_sealed) {
      await this.store.markSessionInvalid(session.id, 'SESSION_CLEARED', 'No stored CASTGC remains for this session.');
      return { kind: 'invalid', session: { ...session, status: 'invalid' } };
    }
    let castgc: string;
    try {
      castgc = this.secrets.open(session.castgc_sealed, castgcAad(session.id));
    } catch {
      await this.store.markSessionInvalid(session.id, 'SESSION_CORRUPT', 'Stored session could not be decrypted.');
      return { kind: 'invalid', session: { ...session, status: 'invalid' } };
    }

    try {
      const identity = await this.cas.identify(castgc, this.config.cas.service);
      if (!identity) {
        await this.store.markSessionInvalid(session.id, 'CAS_CASTGC_INVALID', 'CASTGC is no longer accepted by CAS.');
        return { kind: 'invalid', session: { ...session, status: 'invalid' } };
      }
      const user = await this.requireUserById(session.user_id);
      const displayName = displayNameFromIdentity(identity.attributes);
      const updated =
        options.updateUser
          ? await this.store.updateIdentity(user.id, identity.attributes, displayName)
          : user;
      return { kind: 'valid', session, user: updated };
    } catch (error) {
      if (isNovaError(error) && error.code === 'CAS_UNREACHABLE') {
        return { kind: 'transient', message: error.message };
      }
      this.logger.warn('Unexpected session validation error', { sessionId: session.id, error });
      return { kind: 'transient', message: 'CAS validation failed unexpectedly.' };
    }
  }

  private async requireUser(context: AuthContext): Promise<UserRecord> {
    return this.requireUserById(context.user.id);
  }

  private async requireUserById(userId: string): Promise<UserRecord> {
    const user = await this.store.getUser(userId);
    if (!user) throw new NovaError('AUTH_REQUIRED', AUTH_REQUIRED_MESSAGE);
    return user;
  }

  private nextCheckAt(): Date {
    const base = this.config.keepalive.verifyIntervalSeconds * 1000;
    const jitter = 0.9 + Math.random() * 0.2;
    return new Date(Date.now() + Math.round(base * jitter));
  }

  private mcpConfig(): McpConfigView | null {
    const url = new URL(this.config.http.path, this.config.portal.publicBaseUrl).toString();
    return {
      url,
      json: JSON.stringify({ mcpServers: { nova: { type: 'http', url } } }, null, 2),
    };
  }
}

function displayNameFromIdentity(identity: Record<string, string | string[]>): string | null {
  for (const key of ['displayName', 'cn', 'name', 'nickname']) {
    const value = identity[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) return value[0].trim();
  }
  return null;
}

export function publicError(error: unknown): ReturnType<typeof toPublicError> {
  return toPublicError(error);
}


function cleanOptional(value: string | null | undefined, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}
