import { createCipheriv, randomInt } from 'node:crypto';
import { NovaError } from '../../core/api.js';

/** Charset used by Wisedu's encrypt.js for the random prefix and IV. */
export const RANDOM_CHARSET = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
export const PASSWORD_PREFIX_LENGTH = 64;
export const IV_LENGTH = 16;

export type RandomInt = (maxExclusive: number) => number;

export function randomString(length: number, randomIntFn: RandomInt = randomInt): string {
  if (!Number.isInteger(length) || length < 0) throw new Error('length must be a non-negative integer');
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += RANDOM_CHARSET.charAt(randomIntFn(RANDOM_CHARSET.length));
  }
  return out;
}

export interface EncryptPasswordOptions {
  /** 64 random characters prepended to the password. Exposed for deterministic tests. */
  prefix?: string;
  /** 16-character AES IV. Any IV works because CAS discards the random prefix. */
  iv?: string;
}

/**
 * Reproduce the NJU/Wisedu browser password encryption:
 *
 *   base64(AES-128-CBC(key = pwdEncryptSalt, iv = random16, plaintext = random64 + password))
 *
 * The server decrypts with its own IV and drops the first 64 characters. Because
 * CBC only propagates an IV mismatch into the first 16-byte block, and that block
 * lies inside the discarded prefix, the server-side IV does not need to match.
 */
export function encryptCasPassword(
  password: string,
  salt: string,
  options: EncryptPasswordOptions = {},
): string {
  const key = Buffer.from(salt, 'utf8');
  if (key.length !== 16) {
    throw new NovaError(
      'CAS_PROTOCOL_ERROR',
      `CAS password salt must be 16 bytes for AES-128 (got ${key.length}).`,
    );
  }
  const prefix = options.prefix ?? randomString(PASSWORD_PREFIX_LENGTH);
  if (prefix.length < 16) throw new Error('prefix must be at least 16 characters');

  const ivText = options.iv ?? randomString(IV_LENGTH);
  const iv = Buffer.from(ivText, 'utf8');
  if (iv.length !== IV_LENGTH) throw new Error('IV must be exactly 16 bytes');

  const cipher = createCipheriv('aes-128-cbc', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(`${prefix}${password}`, 'utf8'),
    cipher.final(),
  ]);
  return ciphertext.toString('base64');
}
