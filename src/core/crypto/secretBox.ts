import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { NovaError } from '../errors.js';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SecretBox {
  seal(plaintext: string, aad: string): string;
  open(sealed: string, aad: string): string;
}

/**
 * AES-256-GCM envelope used for CASTGC values. AAD binds each ciphertext to
 * its session, so a sealed CASTGC cannot be moved to another session.
 */
export class AesGcmSecretBox implements SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) {
      throw new NovaError('CONFIG_INVALID', 'The encryption key must be exactly 32 bytes.');
    }
    this.key = Buffer.from(key);
  }

  seal(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(
      '.',
    );
  }

  open(sealed: string, aad: string): string {
    const parts = sealed.split('.');
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw corruptSecret('Unsupported secret envelope.');
    }
    const [, ivPart, tagPart, ciphertextPart] = parts;
    if (!ivPart || !tagPart || !ciphertextPart) throw corruptSecret('Malformed secret envelope.');

    let iv: Buffer;
    let tag: Buffer;
    let ciphertext: Buffer;
    try {
      iv = Buffer.from(ivPart, 'base64url');
      tag = Buffer.from(tagPart, 'base64url');
      ciphertext = Buffer.from(ciphertextPart, 'base64url');
    } catch {
      throw corruptSecret('Malformed secret envelope.');
    }
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw corruptSecret('Malformed secret envelope.');
    }

    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch (error) {
      throw corruptSecret(
        'The stored secret could not be decrypted. The master key may have changed, or the row was tampered with.',
        error,
      );
    }
  }
}

function corruptSecret(message: string, cause?: unknown): NovaError {
  return new NovaError('SESSION_SECRET_CORRUPT', message, { cause });
}

export function castgcAad(sessionId: string): string {
  return `nova:castgc:${sessionId}`;
}
