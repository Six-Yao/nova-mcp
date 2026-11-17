import { createHmac, hkdfSync, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
/** Raw MCP transport session. Sent as Mcp-Session-Id, never as a Bearer token. */
export const AGENT_SESSION_PREFIX = 'nova_sess_';
/** One-time browser login state bound to one MCP transport session. */
export const LOGIN_STATE_PREFIX = 'nova_lgn_';
/** Gateway-issued proxy session for an OAuth client calling /mcp/<slug>. */
export const MANAGED_SESSION_PREFIX = 'nova_mps_';
/** OAuth authorization code, access token and refresh token. */
export const OAUTH_CODE_PREFIX = 'nova_oac_';
export const OAUTH_ACCESS_PREFIX = 'nova_oat_';
export const OAUTH_REFRESH_PREFIX = 'nova_ort_';

export interface TokenMaterial {
  /** Raw secret. Only return it once; never persist it. */
  raw: string;
  /** Keyed hash persisted in PostgreSQL. */
  hash: Buffer;
  /** Short, non-reversible display prefix. */
  prefix: string;
}

/**
 * All bearer-like secrets in nova-mcp use the same construction:
 *
 *   raw  = base64url(32 random bytes)
 *   hash = HMAC-SHA-256(tokenHashKey, raw)
 *
 * The HMAC key is derived from the master key, so a database dump alone cannot
 * be used to test guesses offline without also stealing the master key.
 */
export class TokenManager {
  private readonly tokenHashKey: Buffer;
  private readonly ipHashKey: Buffer;

  constructor(masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('TokenManager requires a 32-byte master key.');
    const salt = Buffer.from('nova-mcp', 'utf8');
    this.tokenHashKey = derive(masterKey, salt, 'token-hash-v1');
    this.ipHashKey = derive(masterKey, salt, 'ip-hash-v1');
  }

  hash(raw: string): Buffer {
    return createHmac('sha256', this.tokenHashKey).update(raw, 'utf8').digest();
  }

  generateAgentSession(): TokenMaterial {
    return this.material(AGENT_SESSION_PREFIX);
  }

  generateLoginState(): TokenMaterial {
    return this.material(LOGIN_STATE_PREFIX);
  }

  generateManagedSession(): TokenMaterial {
    return this.material(MANAGED_SESSION_PREFIX);
  }

  generateOAuthCode(): TokenMaterial {
    return this.material(OAUTH_CODE_PREFIX);
  }

  generateOAuthAccessToken(): TokenMaterial {
    return this.material(OAUTH_ACCESS_PREFIX);
  }

  generateOAuthRefreshToken(): TokenMaterial {
    return this.material(OAUTH_REFRESH_PREFIX);
  }

  private material(prefix: string): TokenMaterial {
    const raw = `${prefix}${randomBytes(TOKEN_BYTES).toString('base64url')}`;
    return {
      raw,
      hash: this.hash(raw),
      prefix: `${prefix}${raw.slice(prefix.length, prefix.length + 10)}…`,
    };
  }

  /** Hash an IP address for audit records. Raw addresses are never stored. */
  ipHash(ip: string): string {
    return createHmac('sha256', this.ipHashKey).update(ip, 'utf8').digest('hex').slice(0, 32);
  }

  /** Extract a plausible raw token from an Authorization: Bearer value. */
  static normalizeBearer(value: string | undefined): string | null {
    if (!value) return null;
    const match = /^Bearer\s+([A-Za-z0-9._~+/=-]{16,512})$/i.exec(value.trim());
    return match?.[1] ?? null;
  }

  static isAgentSession(value: string): boolean {
    return value.startsWith(AGENT_SESSION_PREFIX) && value.length >= AGENT_SESSION_PREFIX.length + 16;
  }

  static isLoginState(value: string): boolean {
    return value.startsWith(LOGIN_STATE_PREFIX) && value.length >= LOGIN_STATE_PREFIX.length + 16;
  }

  static isManagedSession(value: string): boolean {
    return (
      value.startsWith(MANAGED_SESSION_PREFIX) &&
      value.length >= MANAGED_SESSION_PREFIX.length + 16
    );
  }

  static isOAuthAccessToken(value: string): boolean {
    return (
      value.startsWith(OAUTH_ACCESS_PREFIX) &&
      value.length >= OAUTH_ACCESS_PREFIX.length + 16
    );
  }
}

function derive(masterKey: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, salt, Buffer.from(info, 'utf8'), 32));
}
