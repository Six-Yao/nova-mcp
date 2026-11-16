import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from './config.js';

const JSON_LIMIT_DEFAULT = 1024 * 1024;
const FORM_LIMIT_DEFAULT = 16 * 1024;

export class BodyTooLargeError extends Error {}
export class UnsupportedMediaTypeError extends Error {}

export function setBaseHeaders(res: ServerResponse): void {
  res.setHeader('x-content-type-options', 'nosniff');
  // Keep same-origin referrers. Under `no-referrer`, Firefox sends
  // `Origin: null` on same-origin form POSTs, which our CSRF guard must reject.
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}

export function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(html);
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text, 'utf8'),
  });
  res.end(text);
}

export function redirect(res: ServerResponse, location: string, status = 303): void {
  res.writeHead(status, { location, 'cache-control': 'no-store' });
  res.end();
}

export function setCookie(
  res: ServerResponse,
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): void {
  appendSetCookie(
    res,
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`,
  );
}

export function clearCookie(res: ServerResponse, name: string, secure: boolean): void {
  appendSetCookie(
    res,
    `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`,
  );
}

function appendSetCookie(res: ServerResponse, cookie: string): void {
  const existing = res.getHeader('set-cookie');
  const values = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)];
  res.setHeader('set-cookie', [...values, cookie]);
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export async function readJsonBody(
  req: IncomingMessage,
  limit = JSON_LIMIT_DEFAULT,
): Promise<unknown> {
  const contentType = headerValue(req.headers['content-type'])?.toLowerCase() ?? '';
  if (
    contentType &&
    !contentType.startsWith('application/json') &&
    !contentType.includes('+json')
  ) {
    throw new UnsupportedMediaTypeError();
  }
  const raw = await readBody(req, limit);
  if (raw.length === 0) throw new SyntaxError('empty body');
  return JSON.parse(raw.toString('utf8')) as unknown;
}

export async function readForm(
  req: IncomingMessage,
  limit = FORM_LIMIT_DEFAULT,
): Promise<URLSearchParams> {
  const raw = await readBody(req, limit);
  return new URLSearchParams(raw.toString('utf8'));
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > limit) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function clientIp(req: IncomingMessage, config: AppConfig): string {
  if (config.portal.trustProxy) {
    const forwarded = headerValue(req.headers['x-forwarded-for']);
    const first = forwarded?.split(',')[0]?.trim();
    if (first) return first;
  }
  const address = req.socket.remoteAddress ?? 'unknown';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}
