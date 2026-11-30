import type { IncomingMessage, ServerResponse } from "node:http";
import { AppError, publicError, statusForError } from "./errors.js";

export const MAX_BODY_BYTES = 1024 * 1024;

export async function readBody(
  request: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) {
      throw new AppError("PAYLOAD_TOO_LARGE", "请求体过大。");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function readText(
  request: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<string> {
  return (await readBody(request, limit)).toString("utf8");
}

export async function readForm(
  request: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<URLSearchParams> {
  return new URLSearchParams(await readText(request, limit));
}

export async function readJson<T>(
  request: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<T> {
  const text = await readText(request, limit);
  if (text.trim().length === 0) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AppError("INVALID_INPUT", "JSON 格式不正确。");
  }
}

export function securityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}

export function applySecurityHeaders(response: ServerResponse): void {
  for (const [name, value] of Object.entries(securityHeaders())) {
    response.setHeader(name, value);
  }
}

export function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) return;
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.length),
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(payload);
}

export function sendText(
  response: ServerResponse,
  status: number,
  body: string,
  contentType = "text/plain; charset=utf-8",
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) return;
  const payload = Buffer.from(body);
  response.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": String(payload.length),
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(payload);
}

export function sendHtml(
  response: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  applySecurityHeaders(response);
  sendText(response, status, body, "text/html; charset=utf-8", headers);
}

export function redirect(
  response: ServerResponse,
  location: string,
  status = 303,
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    Location: location,
    "Content-Length": "0",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end();
}

export function sendError(
  response: ServerResponse,
  error: unknown,
  requestId: string,
): void {
  const body = publicError(error, requestId);
  sendJson(response, statusForError(error), body);
}

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        cookies[name] = value;
      }
    }
  }
  return cookies;
}

export function serializeCookie(
  name: string,
  value: string,
  options: {
    maxAgeSeconds?: number;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: "Lax" | "Strict" | "None";
    path?: string;
  } = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? "/"}`);
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${options.maxAgeSeconds}`);
  if (options.httpOnly ?? true) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  return parts.join("; ");
}

export function clearCookie(name: string, secure = false): string {
  return serializeCookie(name, "", { maxAgeSeconds: 0, secure });
}

export function bearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

export function headerValue(
  request: IncomingMessage,
  name: string,
): string | null {
  const value = request.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value.join(", ");
  return value ?? null;
}

export function isSameOriginRequest(
  request: IncomingMessage,
  publicOrigin: string,
): boolean {
  const origin = headerValue(request, "origin");
  const fetchSite = headerValue(request, "sec-fetch-site");
  if (origin === "null") {
    // Sandboxed in-app browsers submit same-origin forms with an opaque origin.
    if (fetchSite !== "same-origin" && fetchSite !== "none") return false;
  } else if (origin) {
    try {
      if (new URL(origin).origin !== publicOrigin) return false;
    } catch {
      return false;
    }
  }
  if (fetchSite === "cross-site") return false;
  return true;
}

export function wantsHtml(request: IncomingMessage): boolean {
  return (headerValue(request, "accept") ?? "").includes("text/html");
}
