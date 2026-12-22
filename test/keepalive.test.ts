import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createSilentLogger,
  encryptSecret,
  type StoredNjuSession,
} from "../src/core/api.js";
import {
  KeepaliveService,
  type CasClient,
} from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { njuSession } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const keyRing = createKeyRing(Buffer.alloc(32, 10));

function sessionWithCastgc(): StoredNjuSession {
  return {
    ...njuSession,
    castgcEnvelope: encryptSecret(keyRing.castgc, "CASTGC-1", njuSession.id),
  };
}

function service(check: CasClient["check"], overrides: {
  touched?: string[];
  expired?: string[];
  released?: string[];
} = {}): KeepaliveService {
  const store = {
    leaseKeepaliveSessions: async () => [sessionWithCastgc()],
    touchNjuSession: async (id: string) => {
      overrides.touched?.push(id);
    },
    expireNjuSession: async (id: string) => {
      overrides.expired?.push(id);
    },
    releaseKeepaliveSession: async (id: string) => {
      overrides.released?.push(id);
    },
  } as unknown as Store;
  const cas: CasClient = {
    login: async () => {
      throw new Error("unused");
    },
    check,
    issueServiceTicket: async () => {
      throw new Error("unused");
    },
  };
  return new KeepaliveService({
    store,
    cas,
    keyRing,
    clock,
    logger: createSilentLogger(),
    intervalMs: 60_000,
  });
}

test("keepalive refreshes a valid session", async () => {
  const touched: string[] = [];
  const result = await service(
    async () => ({
      njuSub: njuSession.userId,
      identity: {},
      castgc: "CASTGC-1",
      authTime: clock.now(),
    }),
    { touched },
  ).runOnce();
  assert.deepEqual(result, { checked: 1, expired: 0 });
  assert.deepEqual(touched, [njuSession.id]);
});

test("keepalive expires a session rejected by CAS", async () => {
  const expired: string[] = [];
  const result = await service(
    async () => {
      throw new AppError("NO_ACTIVE_SESSION", "expired");
    },
    { expired },
  ).runOnce();
  assert.deepEqual(result, { checked: 1, expired: 1 });
  assert.deepEqual(expired, [njuSession.id]);
});

test("keepalive releases the lease on transient upstream failure", async () => {
  const released: string[] = [];
  const result = await service(
    async () => {
      throw new AppError("UPSTREAM_UNAVAILABLE", "down");
    },
    { released },
  ).runOnce();
  assert.deepEqual(result, { checked: 1, expired: 0 });
  assert.deepEqual(released, [njuSession.id]);
});
