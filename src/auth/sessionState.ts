import type { SessionLookup } from '../core/api.js';
import type { SessionReader } from '../persistence/api.js';

/**
 * True only when the account has a live NJU session with a decryptable CASTGC.
 * Shared by Agent-session auth and OAuth so both follow the same lifetime.
 */
export async function hasActiveSession(store: SessionReader, userId: string): Promise<boolean> {
  const session = await store.getLiveSession(userId);
  return Boolean(session && session.status === 'active' && session.castgc_sealed);
}

/** Adapter used by OAuth; it depends only on the contract, not on auth internals. */
export function createSessionLookup(store: SessionReader): SessionLookup {
  return {
    hasActiveSession: (userId) => hasActiveSession(store, userId),
  };
}
