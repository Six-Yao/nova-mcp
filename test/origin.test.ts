import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import { isSameOriginRequest } from "../src/core/api.js";
import { fakeIncoming } from "./fakeHttp.js";

const publicOrigin = "https://mcp.njunova.com";

function request(headers: Record<string, string>): IncomingMessage {
  return fakeIncoming("POST", "/login", headers) as unknown as IncomingMessage;
}

test("accepts same-origin form posts", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: publicOrigin, "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    true,
  );
});

test("accepts same-site form posts", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: publicOrigin, "sec-fetch-site": "same-site" }),
      publicOrigin,
    ),
    true,
  );
});

test("normalizes an explicit default port", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: `${publicOrigin}:443`, "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    true,
  );
});

test("rejects cross-site form posts", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: publicOrigin, "sec-fetch-site": "cross-site" }),
      publicOrigin,
    ),
    false,
  );
});

test("rejects a mismatched origin", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: "https://attacker.example", "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    false,
  );
});

test("accepts an opaque same-origin form post", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: "null", "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    true,
  );
});

test("rejects an opaque cross-site form post", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: "null", "sec-fetch-site": "cross-site" }),
      publicOrigin,
    ),
    false,
  );
});

test("rejects an opaque origin without fetch metadata", () => {
  assert.equal(
    isSameOriginRequest(request({ origin: "null" }), publicOrigin),
    false,
  );
});

test("rejects an invalid origin", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: "not a url", "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    false,
  );
});

test("allows non-browser clients without origin headers", () => {
  assert.equal(isSameOriginRequest(request({}), publicOrigin), true);
});
