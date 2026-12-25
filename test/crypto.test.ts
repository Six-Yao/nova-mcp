import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import test from "node:test";
import {
  createKeyRing,
  decryptSecret,
  deriveKey,
  encryptCasPassword,
  encryptSecret,
  parseMasterKey,
  pkceChallenge,
  signJwt,
  verifyJwt,
} from "../src/core/api.js";

const masterKey = Buffer.alloc(32, 7);
const keyRing = createKeyRing(masterKey);
const now = Math.floor(Date.now() / 1000);

test("CAS password encryption prefixes 64 random characters", () => {
  const salt = "0123456789abcdef";
  const prefix = "a".repeat(64);
  const iv = "0123456789abcdef";
  const ciphertext = encryptCasPassword("secret", salt, { prefix, iv });
  const decipher = createDecipheriv(
    "aes-128-cbc",
    Buffer.from(salt, "utf8"),
    Buffer.from(iv, "utf8"),
  );
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  assert.equal(plaintext, `${prefix}secret`);
  assert.throws(() => encryptCasPassword("secret", "short"), /16 bytes/);
});

test("master keys and HKDF derivations are validated and purpose-separated", () => {
  assert.deepEqual(deriveKey(masterKey, "a"), deriveKey(masterKey, "a"));
  assert.notDeepEqual(deriveKey(masterKey, "a"), deriveKey(masterKey, "b"));

  const base64 = Buffer.alloc(32, 9).toString("base64");
  assert.equal(parseMasterKey(base64).length, 32);
  const hex = Buffer.alloc(32, 9).toString("hex");
  assert.deepEqual(parseMasterKey(hex), Buffer.alloc(32, 9));
  assert.throws(() => parseMasterKey("short"));
});

test("Ed25519 JWT signs, verifies and enforces audience", () => {
  const token = signJwt(
    {
      iss: "https://nova.example",
      sub: "user-1",
      aud: "calendar",
      iat: now,
      exp: now + 300,
      jti: "jti-1",
      scope: "calendar:read",
    },
    keyRing,
  );
  const claims = verifyJwt(token, {
    publicKey: keyRing.assertionPublicKey,
    expectedKeyId: keyRing.assertionKeyId,
    audience: "calendar",
    issuer: "https://nova.example",
    nowSeconds: now,
  });
  assert.equal(claims.sub, "user-1");
  assert.throws(
    () =>
      verifyJwt(token, {
        publicKey: keyRing.assertionPublicKey,
        audience: "other",
        nowSeconds: now,
      }),
    /audience mismatch/,
  );
});

test("AES-256-GCM binds ciphertext to associated data", () => {
  const envelope = encryptSecret(keyRing.castgc, "CASTGC-secret", "session-1");
  assert.equal(decryptSecret(keyRing.castgc, envelope, "session-1"), "CASTGC-secret");
  assert.throws(() => decryptSecret(keyRing.castgc, envelope, "session-2"));
  const parts = envelope.split(".");
  const tag = Buffer.from(parts[2]!, "base64url");
  tag[0] = tag[0]! ^ 1;
  parts[2] = tag.toString("base64url");
  assert.throws(() =>
    decryptSecret(keyRing.castgc, parts.join("."), "session-1"),
  );
});

test("PKCE S256 matches RFC 7636 vector", () => {
  assert.equal(
    pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});
