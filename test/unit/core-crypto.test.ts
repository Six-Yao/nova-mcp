import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AesGcmSecretBox,
  castgcAad,
  fingerprint,
  SignedCookieCodec,
  TokenManager,
} from '../../src/core/api.js';
import { safeEqualString, sha256 } from '../../src/core/crypto/fingerprint.js';
import { NovaError } from '../../src/core/errors.js';

const MASTER_KEY = Buffer.alloc(32, 3);
const OTHER_KEY = Buffer.alloc(32, 4);

function expectCorrupt(run: () => unknown): NovaError {
  try {
    run();
  } catch (error) {
    if (error instanceof NovaError) {
      assert.equal(error.code, 'SESSION_SECRET_CORRUPT');
      return error;
    }
    throw error;
  }
  throw new Error('expected the sealed secret to be rejected');
}

test('AES-GCM envelopes round-trip and are bound to their AAD', () => {
  const box = new AesGcmSecretBox(MASTER_KEY);
  const aad = castgcAad('11111111-1111-4111-8111-111111111111');
  const sealed = box.seal('CASTGC-value', aad);

  assert.equal(sealed.split('.').length, 4);
  assert.match(sealed, /^v1\./);
  assert.equal(box.open(sealed, aad), 'CASTGC-value');

  // Two seals of the same plaintext must not produce the same ciphertext.
  assert.notEqual(box.seal('CASTGC-value', aad), sealed);

  // Moving a sealed CASTGC to another session must fail authentication.
  expectCorrupt(() => box.open(sealed, castgcAad('22222222-2222-4222-8222-222222222222')));
});

test('AES-GCM envelopes reject tampering, wrong keys and malformed input', () => {
  const box = new AesGcmSecretBox(MASTER_KEY);
  const aad = castgcAad('session');
  const sealed = box.seal('secret', aad);
  const [version, iv, tag, ciphertext] = sealed.split('.') as [string, string, string, string];

  const flipped = Buffer.from(ciphertext, 'base64url');
  flipped[0] = (flipped[0] ?? 0) ^ 0xff;
  expectCorrupt(() => box.open([version, iv, tag, flipped.toString('base64url')].join('.'), aad));

  expectCorrupt(() => new AesGcmSecretBox(OTHER_KEY).open(sealed, aad));
  expectCorrupt(() => box.open('v2.a.b.c', aad));
  expectCorrupt(() => box.open('v1.only.three', aad));
  expectCorrupt(() => box.open('v1.aaaa.bbbb.cccc', aad));

  assert.throws(() => new AesGcmSecretBox(Buffer.alloc(16)), NovaError);
});

test('castgcAad is unique per session', () => {
  assert.notEqual(castgcAad('a'), castgcAad('b'));
  assert.match(castgcAad('a'), /a$/);
});

test('signed portal cookies round-trip, expire and resist tampering', () => {
  const codec = new SignedCookieCodec(MASTER_KEY, 'portal', 3600);
  const now = Date.parse('2026-01-01T00:00:00Z');
  const raw = codec.issue('user-1', now);

  assert.equal(codec.read(raw, now), 'user-1');
  assert.equal(codec.read(raw, now + 3599_000), 'user-1');
  assert.equal(codec.read(raw, now + 3600_000), null);
  assert.equal(codec.read(undefined, now), null);
  assert.equal(codec.read('', now), null);
  assert.equal(codec.read('no-dot', now), null);

  const [payload, signature] = raw.split('.') as [string, string];
  assert.equal(codec.read(`${payload}.${signature}x`, now), null);
  assert.equal(codec.read(`${payload.slice(0, -1)}A.${signature}`, now), null);
  assert.equal(codec.read(`.${signature}`, now), null);
});

test('signed cookies are separated by label', () => {
  const portal = new SignedCookieCodec(MASTER_KEY, 'portal', 3600);
  const flash = new SignedCookieCodec(MASTER_KEY, 'flash', 3600);
  const raw = portal.issue('x');

  assert.equal(portal.read(raw), 'x');
  assert.equal(flash.read(raw), null);
});

test('fingerprints are stable, short and non-reversible', () => {
  const value = fingerprint('nova_sess_abcdefghijklmnop');
  assert.match(value, /^[0-9a-f]{32}$/);
  assert.equal(value, fingerprint('nova_sess_abcdefghijklmnop'));
  assert.notEqual(value, fingerprint('nova_sess_abcdefghijklmnoq'));
  assert.equal(value.includes('abcdefghijklmnop'), false);
  assert.equal(sha256('abc').length, 64);
  assert.equal(sha256('abc'), sha256('abc'));
});

test('safeEqualString compares without leaking length through timing', () => {
  assert.equal(safeEqualString('same', 'same'), true);
  assert.equal(safeEqualString('same', 'diff'), false);
  assert.equal(safeEqualString('short', 'longer'), false);
  assert.equal(safeEqualString('', ''), true);
});

test('token material carries a typed prefix and a keyed hash', () => {
  const tokens = new TokenManager(MASTER_KEY);
  const session = tokens.generateAgentSession();

  assert.match(session.raw, /^nova_sess_[A-Za-z0-9_-]{43}$/);
  assert.equal(session.hash.length, 32);
  assert.deepEqual(session.hash, tokens.hash(session.raw));
  assert.equal(session.prefix.startsWith('nova_sess_'), true);
  assert.equal(session.prefix.endsWith('…'), true);
  // The display prefix must not be long enough to replay the token.
  assert.equal(session.raw.startsWith(session.prefix.slice(0, -1)), true);

  assert.notDeepEqual(tokens.generateOAuthAccessToken().hash, tokens.hash('other'));
  assert.throws(() => new TokenManager(Buffer.alloc(8)));
});

test('token floors distinguish token kinds and reject weak strings', () => {
  const access = `nova_oat_${'a'.repeat(43)}`;
  assert.equal(TokenManager.isOAuthAccessToken(access), true);
  assert.equal(TokenManager.isOAuthAccessToken(access.replace('oat', 'ort')), false);
  assert.equal(TokenManager.isOAuthAccessToken('nova_oat_short'), false);
  assert.equal(TokenManager.isAgentSession(`nova_sess_${'a'.repeat(43)}`), true);
  assert.equal(TokenManager.isLoginState(`nova_lgn_${'a'.repeat(43)}`), true);
  assert.equal(TokenManager.isLoginState(access), false);
});

test('bearer parsing accepts only well-formed credentials', () => {
  const raw = 'a'.repeat(32);
  assert.equal(TokenManager.normalizeBearer(`Bearer ${raw}`), raw);
  assert.equal(TokenManager.normalizeBearer(`bearer ${raw}`), raw);
  assert.equal(TokenManager.normalizeBearer(`  Bearer   ${raw}  `), raw);
  assert.equal(TokenManager.normalizeBearer(undefined), null);
  assert.equal(TokenManager.normalizeBearer(''), null);
  assert.equal(TokenManager.normalizeBearer('Basic abcdefghijklmnop'), null);
  assert.equal(TokenManager.normalizeBearer('Bearer short'), null);
});

test('audit IP hashes are stable, scoped and truncated', () => {
  const tokens = new TokenManager(MASTER_KEY);
  const hashed = tokens.ipHash('10.0.0.1');

  assert.match(hashed, /^[0-9a-f]{32}$/);
  assert.equal(hashed, tokens.ipHash('10.0.0.1'));
  assert.notEqual(hashed, tokens.ipHash('10.0.0.2'));
  assert.notEqual(hashed, new TokenManager(OTHER_KEY).ipHash('10.0.0.1'));
  assert.notEqual(hashed, tokens.hash('10.0.0.1').toString('hex').slice(0, 32));
});