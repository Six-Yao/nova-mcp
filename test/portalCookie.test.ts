import assert from "node:assert/strict";
import test from "node:test";
import { PortalCookieCodec } from "../src/portal/api.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };

test("portal cookie round-trips and rejects tampering", () => {
  const codec = new PortalCookieCodec(Buffer.alloc(32, 1), clock);
  const value = codec.encode("user-1", 3600);
  assert.doesNotMatch(value, /user-1/);
  assert.match(value, /^v1\./);
  assert.equal(codec.decode(value)?.userId, "user-1");
  const tampered = value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
  assert.equal(codec.decode(tampered), null);
  assert.equal(new PortalCookieCodec(Buffer.alloc(32, 2), clock).decode(value), null);
});

test("portal cookie expires", () => {
  let now = new Date("2026-01-01T00:00:00Z");
  const codec = new PortalCookieCodec(Buffer.alloc(32, 1), {
    now: () => now,
  });
  const value = codec.encode("user-1", 60);
  now = new Date("2026-01-01T00:02:00Z");
  assert.equal(codec.decode(value), null);
});
