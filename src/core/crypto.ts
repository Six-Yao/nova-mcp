import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  randomInt,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

const ED25519_PKCS8_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
const HKDF_SALT = Buffer.from("nova-mcp-v1");

export interface KeyRing {
  masterKey: Buffer;
  tokenHmac: Buffer;
  cookieHmac: Buffer;
  ipHmac: Buffer;
  castgc: Buffer;
  sessionEnvelope: Buffer;
  boxToken: Buffer;
  assertionPrivateKey: KeyObject;
  assertionPublicKey: KeyObject;
  assertionKeyId: string;
}

export function deriveKey(
  masterKey: Buffer,
  purpose: string,
  length = 32,
): Buffer {
  return Buffer.from(hkdfSync("sha256", masterKey, HKDF_SALT, purpose, length));
}

export function createKeyRing(
  masterKey: Buffer,
  assertionKeyId = "nova-ed25519-v1",
): KeyRing {
  const assertionSeed = deriveKey(masterKey, "assertion-ed25519-seed");
  const assertionPrivateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, assertionSeed]),
    format: "der",
    type: "pkcs8",
  });
  return {
    masterKey,
    tokenHmac: deriveKey(masterKey, "token-hmac"),
    cookieHmac: deriveKey(masterKey, "cookie-hmac"),
    ipHmac: deriveKey(masterKey, "ip-hmac"),
    castgc: deriveKey(masterKey, "castgc-aes"),
    sessionEnvelope: deriveKey(masterKey, "managed-session-aes"),
    boxToken: deriveKey(masterKey, "box-token-aes"),
    assertionPrivateKey,
    assertionPublicKey: createPublicKey(assertionPrivateKey),
    assertionKeyId,
  };
}

export function parseMasterKey(value: string): Buffer {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error("NOVA_MASTER_KEY is empty");
  }
  if (/^[0-9a-fA-F]{64,}$/.test(trimmed) && trimmed.length % 2 === 0) {
    return Buffer.from(trimmed, "hex");
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length % 4 === 0) {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.length >= 32) return decoded;
  }
  const raw = Buffer.from(trimmed, "utf8");
  if (raw.length < 32) {
    throw new Error("NOVA_MASTER_KEY must contain at least 32 bytes");
  }
  return raw;
}

export function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

export function fromBase64url(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function randomId(): string {
  return randomUUID();
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmacToken(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value).digest("base64url");
}

export function hmacHex(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function encryptSecret(
  key: Buffer,
  plaintext: string,
  associatedData: string,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associatedData, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    base64url(iv),
    base64url(cipher.getAuthTag()),
    base64url(ciphertext),
  ].join(".");
}

export function decryptSecret(
  key: Buffer,
  envelope: string,
  associatedData: string,
): string {
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("unsupported secret envelope");
  }
  const [, ivPart, tagPart, ciphertextPart] = parts;
  if (!ivPart || !tagPart || !ciphertextPart) {
    throw new Error("malformed secret envelope");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, fromBase64url(ivPart));
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(fromBase64url(tagPart));
  return Buffer.concat([
    decipher.update(fromBase64url(ciphertextPart)),
    decipher.final(),
  ]).toString("utf8");
}

export interface JwtClaims {
  iss?: string;
  sub?: string;
  aud?: string;
  exp?: number;
  iat?: number;
  nbf?: number;
  jti?: string;
  scope?: string;
  [claim: string]: unknown;
}

export function signJwt(
  claims: JwtClaims,
  key: KeyRing,
  kid = key.assertionKeyId,
): string {
  const header = { alg: "EdDSA", typ: "JWT", kid };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedClaims = base64url(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = sign(null, Buffer.from(signingInput), key.assertionPrivateKey);
  return `${signingInput}.${base64url(signature)}`;
}

export interface VerifyJwtOptions {
  publicKey: KeyObject;
  expectedAlgorithm?: string;
  expectedKeyId?: string;
  audience?: string;
  issuer?: string;
  nowSeconds?: number;
  clockToleranceSeconds?: number;
  clock?: () => Date;
}

export function verifyJwt(token: string, options: VerifyJwtOptions): JwtClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed JWT");
  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  if (!encodedHeader || !encodedClaims || !encodedSignature) {
    throw new Error("malformed JWT");
  }
  const header = JSON.parse(fromBase64url(encodedHeader).toString("utf8")) as {
    alg?: string;
    kid?: string;
  };
  const expectedAlgorithm = options.expectedAlgorithm ?? "EdDSA";
  if (header.alg !== expectedAlgorithm) throw new Error("unexpected JWT algorithm");
  if (options.expectedKeyId && header.kid !== options.expectedKeyId) {
    throw new Error("unexpected JWT key id");
  }
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const valid = verify(
    null,
    Buffer.from(signingInput),
    options.publicKey,
    fromBase64url(encodedSignature),
  );
  if (!valid) throw new Error("invalid JWT signature");

  const claims = JSON.parse(
    fromBase64url(encodedClaims).toString("utf8"),
  ) as JwtClaims;
  const nowSeconds =
    options.nowSeconds ?? Math.floor((options.clock?.() ?? new Date()).getTime() / 1000);
  const tolerance = options.clockToleranceSeconds ?? 5;
  if (typeof claims.exp !== "number" || claims.exp + tolerance < nowSeconds) {
    throw new Error("JWT expired");
  }
  if (typeof claims.iat !== "number" || claims.iat - tolerance > nowSeconds) {
    throw new Error("JWT issued in the future");
  }
  if (options.audience && claims.aud !== options.audience) {
    throw new Error("JWT audience mismatch");
  }
  if (options.issuer && claims.iss !== options.issuer) {
    throw new Error("JWT issuer mismatch");
  }
  return claims;
}

export interface Jwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  alg: "EdDSA";
  use: "sig";
}

export function publicJwk(key: KeyRing): Jwk {
  const exported = key.assertionPublicKey.export({ format: "jwk" });
  if (!exported.x) throw new Error("Ed25519 public key export failed");
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: exported.x,
    kid: key.assertionKeyId,
    alg: "EdDSA",
    use: "sig",
  };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

const CAS_RANDOM_CHARSET =
  "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678";

export function encryptCasPassword(
  password: string,
  salt: string,
  options: { prefix?: string; iv?: string } = {},
): string {
  const key = Buffer.from(salt, "utf8");
  if (key.length !== 16) {
    throw new Error("CAS password salt must be 16 bytes");
  }
  const prefix = options.prefix ?? randomCasString(64);
  const iv = Buffer.from(options.iv ?? randomCasString(16), "utf8");
  if (iv.length !== 16) {
    throw new Error("CAS password IV must be 16 bytes");
  }
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([
    cipher.update(`${prefix}${password}`, "utf8"),
    cipher.final(),
  ]).toString("base64");
}

function randomCasString(length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += CAS_RANDOM_CHARSET.charAt(randomInt(CAS_RANDOM_CHARSET.length));
  }
  return value;
}

const SCOPE_PATTERN = /^[A-Za-z0-9:_-]{1,120}$/;

export function isValidScope(scope: string): boolean {
  return SCOPE_PATTERN.test(scope);
}

export function parseScopes(value: string | null | undefined): string[] {
  if (!value) return [];
  const seen = new Set<string>();
  for (const part of value.split(/\s+/)) {
    if (part.length === 0) continue;
    if (!isValidScope(part)) {
      throw new Error(`invalid scope: ${part}`);
    }
    seen.add(part);
  }
  return [...seen];
}

export function isScopeSubset(requested: string[], granted: string[]): boolean {
  const grantedSet = new Set(granted);
  return requested.every((scope) => grantedSet.has(scope));
}
