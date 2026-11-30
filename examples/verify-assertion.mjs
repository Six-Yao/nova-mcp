import { createPublicKey, verify } from "node:crypto";

const baseUrl = process.env.NOVA_BASE_URL ?? "https://nova.example.com";
const issuer = process.env.NOVA_ASSERTION_ISSUER ?? new URL(baseUrl).origin;
const audience = process.env.NOVA_AUDIENCE;
const token = process.argv[2];

if (!audience || !token) {
  console.error("usage: NOVA_AUDIENCE=calendar node examples/verify-assertion.mjs <jwt>");
  process.exit(2);
}

const [headerPart, claimsPart, signaturePart] = token.split(".");
if (!headerPart || !claimsPart || !signaturePart) {
  throw new Error("malformed JWT");
}
const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
const claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8"));
if (header.alg !== "EdDSA") throw new Error("unexpected algorithm");
if (claims.aud !== audience) throw new Error("audience mismatch");
if (claims.iss !== issuer) throw new Error("issuer mismatch");
const now = Math.floor(Date.now() / 1000);
if (typeof claims.exp !== "number" || claims.exp <= now) {
  throw new Error("expired");
}
if (typeof claims.iat !== "number" || claims.iat > now + 60) {
  throw new Error("issued in the future");
}
if (typeof claims.nbf === "number" && claims.nbf > now + 60) {
  throw new Error("not yet valid");
}

const response = await fetch(new URL("/.well-known/nova-jwks.json", baseUrl), {
  redirect: "error",
});
if (!response.ok) throw new Error(`JWKS request failed: ${response.status}`);
const jwks = await response.json();
const jwk = jwks.keys?.find((key) => key.kid === header.kid);
if (!jwk) throw new Error("unknown kid");
const publicKey = createPublicKey({ key: jwk, format: "jwk" });
const valid = verify(
  null,
  Buffer.from(`${headerPart}.${claimsPart}`),
  publicKey,
  Buffer.from(signaturePart, "base64url"),
);
if (!valid) throw new Error("invalid signature");

console.log(JSON.stringify({ sub: claims.sub, scope: claims.scope, exp: claims.exp }));
