import { randomBytes } from 'node:crypto';

/**
 * Generate a 32-byte AES-256-GCM master key for NOVA_MASTER_KEY.
 *
 * Usage:
 *   npm run keygen            # base64 (default)
 *   npm run keygen -- --hex   # 64 hex characters
 *
 * Back up the key. Losing it makes every stored CASTGC unreadable and every
 * connection token unverifiable; leaking it lets an attacker decrypt sessions
 * and test stolen token hashes offline.
 */
const asHex = process.argv.includes('--hex');
const key = randomBytes(32);
const value = asHex ? key.toString('hex') : key.toString('base64');

console.error('# Add this line to .env (never commit it):');
console.log(`NOVA_MASTER_KEY=${value}`);
