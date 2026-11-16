import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/**
 * Small signed-cookie codec for the portal. It is intentionally not a session
 * table: the portal only needs "this browser proved this NJU user", and the
 * authoritative login state remains nju_sessions in PostgreSQL.
 */
export class SignedCookieCodec {
  private readonly key: Buffer;

  constructor(
    masterKey: Buffer,
    label: string,
    private readonly ttlSeconds: number,
  ) {
    if (masterKey.length !== 32) throw new Error('SignedCookieCodec requires a 32-byte master key.');
    this.key = Buffer.from(
      hkdfSync(
        'sha256',
        masterKey,
        Buffer.from('nova-mcp', 'utf8'),
        Buffer.from(`portal-cookie:${label}:v1`, 'utf8'),
        32,
      ),
    );
  }

  issue(value: string, now = Date.now()): string {
    const payload = Buffer.from(
      JSON.stringify({ v: value, exp: Math.floor(now / 1000) + this.ttlSeconds }),
      'utf8',
    ).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  read(raw: string | undefined, now = Date.now()): string | null {
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const payload = raw.slice(0, dot);
    const signature = raw.slice(dot + 1);
    const expected = this.sign(payload);
    const a = Buffer.from(signature, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        v?: unknown;
        exp?: unknown;
      };
      if (typeof parsed.v !== 'string' || typeof parsed.exp !== 'number') return null;
      if (parsed.exp <= Math.floor(now / 1000)) return null;
      return parsed.v;
    } catch {
      return null;
    }
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload, 'utf8').digest('base64url');
  }
}

export const PORTAL_COOKIE = 'nova_portal';
export const FLASH_COOKIE = 'nova_flash';
