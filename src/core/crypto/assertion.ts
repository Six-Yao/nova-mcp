import {
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomUUID,
  sign as cryptoSign,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';

export interface AssertionClaims {
  issuer: string;
  subject: string;
  audience: string;
  scopes: string[];
  ttlSeconds: number;
  agentId: string;
  njuSubject: string | null;
  authTime: Date;
}

export interface SignedAssertion {
  assertion: string;
  expiresAt: Date;
  keyId: string;
}

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const KEY_ID = 'nova-ed25519-v1';

/**
 * Signs short-lived identity assertions for future managed MCP servers.
 *
 * The Ed25519 seed is derived deterministically from the master key, so the
 * public JWKS stays stable across restarts without another secret to rotate.
 * Downstream services verify the signature; they never see CASTGC or passwords.
 */
export class AssertionSigner {
  private readonly privateKey: KeyObject;
  private readonly publicJwk: JsonWebKey;

  constructor(masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('AssertionSigner requires a 32-byte master key.');
    const seed = Buffer.from(
      hkdfSync(
        'sha256',
        masterKey,
        Buffer.from('nova-mcp', 'utf8'),
        Buffer.from('assertion-signing-v1', 'utf8'),
        32,
      ),
    );
    this.privateKey = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    const jwk = createPublicKey(this.privateKey).export({ format: 'jwk' }) as JsonWebKey;
    this.publicJwk = { ...jwk, kid: KEY_ID, use: 'sig', alg: 'EdDSA' };
  }

  get keyId(): string {
    return KEY_ID;
  }

  jwks(): { keys: JsonWebKey[] } {
    return { keys: [this.publicJwk] };
  }

  sign(claims: AssertionClaims): SignedAssertion {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + claims.ttlSeconds;
    const header = { alg: 'EdDSA', typ: 'JWT', kid: KEY_ID };
    const payload = {
      iss: claims.issuer,
      sub: claims.subject,
      aud: claims.audience,
      iat: now,
      exp,
      jti: randomUUID(),
      scope: claims.scopes.join(' '),
      agent_id: claims.agentId,
      nju_sub: claims.njuSubject,
      'nju.auth_time': Math.floor(claims.authTime.getTime() / 1000),
      acr: 'nju-cas',
    };
    const signingInput = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`;
    const signature = cryptoSign(null, Buffer.from(signingInput, 'utf8'), this.privateKey);
    return {
      assertion: `${signingInput}.${signature.toString('base64url')}`,
      expiresAt: new Date(exp * 1000),
      keyId: KEY_ID,
    };
  }
}

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}
