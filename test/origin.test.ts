import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import { isSameOriginRequest } from "../src/core/api.js";
import { fakeIncoming } from "./fakeHttp.js";

const publicOrigin = "https://mcp.njunova.com";

function request(headers: Record<string, string>): IncomingMessage {
  return fakeIncoming("POST", "/login", headers) as unknown as IncomingMessage;
}

test("allows trusted same-origin and non-browser requests", () => {
  const accepted: Array<Record<string, string>> = [
    { origin: publicOrigin, "sec-fetch-site": "same-origin" },
    { origin: publicOrigin, "sec-fetch-site": "same-site" },
    { origin: `${publicOrigin}:443`, "sec-fetch-site": "same-origin" },
    {},
  ];

  for (const headers of accepted) {
    assert.equal(isSameOriginRequest(request(headers), publicOrigin), true);
  }
});

test("uses fetch metadata to decide opaque-origin requests", () => {
  assert.equal(
    isSameOriginRequest(
      request({ origin: "null", "sec-fetch-site": "same-origin" }),
      publicOrigin,
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      request({ origin: "null", "sec-fetch-site": "cross-site" }),
      publicOrigin,
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(request({ origin: "null" }), publicOrigin),
    false,
  );
});

test("rejects cross-site, mismatched and invalid origins", () => {
  const rejected: Array<Record<string, string>> = [
    { origin: publicOrigin, "sec-fetch-site": "cross-site" },
    { origin: "https://attacker.example", "sec-fetch-site": "same-origin" },
    { origin: "not a url", "sec-fetch-site": "same-origin" },
  ];

  for (const headers of rejected) {
    assert.equal(isSameOriginRequest(request(headers), publicOrigin), false);
  }
});
