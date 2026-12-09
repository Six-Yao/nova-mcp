import {
  AppError,
  BROWSER_SCOPE,
  constantTimeEqual,
  parseScopes,
  verifyJwt,
  type Clock,
  type KeyRing,
  type PublicErrorCode,
} from "../core/api.js";
import type {
  BrowserAction,
  BrowserNetworkEvent,
  BrowserTokenGrant,
  BrowserWait,
} from "./types.js";

const MAX_URL_LENGTH = 4096;
const MAX_SELECTOR_LENGTH = 512;
const MAX_FILL_LENGTH = 64 * 1024;
const MAX_WAIT_MS = 30_000;
const REF_PATTERN = /^e[0-9]{1,6}$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const PRESS_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
]);

function waitPolicy(value: unknown): BrowserWait {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("INVALID_ACTION", "wait 必须为对象。");
  }
  const wait = value as Record<string, unknown>;
  const until = wait.until;
  if (
    until !== "domcontentloaded" &&
    until !== "load" &&
    until !== "networkidle" &&
    until !== "selector"
  ) {
    throw new AppError("INVALID_ACTION", "wait.until 不受支持。");
  }
  let selector: string | undefined;
  if (until === "selector") {
    if (
      typeof wait.selector !== "string" ||
      wait.selector.length === 0 ||
      wait.selector.length > MAX_SELECTOR_LENGTH
    ) {
      throw new AppError("INVALID_ACTION", "wait.selector 格式不正确。");
    }
    selector = wait.selector;
  }
  let timeoutMs: number | undefined;
  if (wait.timeoutMs !== undefined) {
    if (
      typeof wait.timeoutMs !== "number" ||
      !Number.isInteger(wait.timeoutMs) ||
      wait.timeoutMs < 100 ||
      wait.timeoutMs > MAX_WAIT_MS
    ) {
      throw new AppError("INVALID_ACTION", "wait.timeoutMs 必须在 100-30000 之间。");
    }
    timeoutMs = wait.timeoutMs;
  }
  return {
    until,
    ...(selector ? { selector } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
}

function refPolicy(value: unknown): string {
  if (typeof value !== "string" || !REF_PATTERN.test(value)) {
    throw new AppError("INVALID_ACTION", "ref 格式不正确。");
  }
  return value;
}

export function validateBrowserAction(value: unknown): BrowserAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("INVALID_ACTION", "动作必须为对象。");
  }
  const action = value as Record<string, unknown>;
  switch (action.action) {
    case "navigate": {
      if (
        typeof action.url !== "string" ||
        action.url.length === 0 ||
        action.url.length > MAX_URL_LENGTH
      ) {
        throw new AppError("INVALID_ACTION", "navigate.url 格式不正确。");
      }
      return {
        action: "navigate",
        url: action.url,
        ...(action.wait === undefined ? {} : { wait: waitPolicy(action.wait) }),
      };
    }
    case "click":
      return { action: "click", ref: refPolicy(action.ref) };
    case "fill": {
      if (typeof action.value !== "string" || action.value.length > MAX_FILL_LENGTH) {
        throw new AppError("INVALID_ACTION", "fill.value 格式不正确。");
      }
      return {
        action: "fill",
        ref: refPolicy(action.ref),
        value: action.value,
      };
    }
    case "press":
      if (typeof action.key !== "string" || !PRESS_KEYS.has(action.key)) {
        throw new AppError("INVALID_ACTION", "press.key 不受支持。");
      }
      return { action: "press", key: action.key };
    case "wait":
      return { action: "wait", wait: waitPolicy(action.wait) };
    case "snapshot": {
      const format = action.format ?? "both";
      if (format !== "html" && format !== "text" && format !== "both") {
        throw new AppError("INVALID_ACTION", "snapshot.format 不受支持。");
      }
      return { action: "snapshot", format };
    }
    default:
      throw new AppError("INVALID_ACTION", "动作不受支持。");
  }
}

export function validateSessionId(value: string): string {
  if (!SESSION_ID_PATTERN.test(value)) {
    throw new AppError("BROWSER_SESSION_NOT_FOUND", "浏览器会话不存在。");
  }
  return value;
}

export function allowedOrigin(value: string, allowed: ReadonlySet<string>): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("URL_NOT_ALLOWED", "URL 不在允许范围内。");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    !allowed.has(url.origin)
  ) {
    throw new AppError("URL_NOT_ALLOWED", "URL 不在允许范围内。");
  }
  return url;
}

export function sanitizeNetworkEvent(value: unknown): BrowserNetworkEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (
    typeof event.origin !== "string" ||
    typeof event.method !== "string" ||
    typeof event.path !== "string" ||
    typeof event.status !== "number" ||
    !Number.isInteger(event.status)
  ) {
    return null;
  }
  return {
    origin: event.origin,
    method: event.method.slice(0, 16),
    path: event.path.slice(0, 2048),
    status: event.status,
  };
}

export function verifyBrowserToken(
  token: string,
  keyRing: KeyRing,
  assertionIssuer: string,
  clock: Clock,
): BrowserTokenGrant {
  let claims;
  try {
    claims = verifyJwt(token, {
      publicKey: keyRing.assertionPublicKey,
      expectedAlgorithm: "EdDSA",
      expectedKeyId: keyRing.assertionKeyId,
      audience: "nova-browser",
      issuer: assertionIssuer,
      clock: () => clock.now(),
    });
  } catch {
    throw new AppError("AUTH_REQUIRED", "browser token 无效或已过期。");
  }
  if (
    typeof claims.sub !== "string" ||
    typeof claims.principal_kind !== "string" ||
    (claims.principal_kind !== "agent" &&
      claims.principal_kind !== "oauth_client") ||
    typeof claims.principal_id !== "string" ||
    typeof claims.managed_mcp_id !== "string" ||
    typeof claims.installation_id !== "string" ||
    typeof claims.scope !== "string"
  ) {
    throw new AppError("AUTH_REQUIRED", "browser token claims 不完整。");
  }
  let scopes: string[];
  try {
    scopes = parseScopes(claims.scope);
  } catch {
    throw new AppError("AUTH_REQUIRED", "browser token scope 格式不正确。");
  }
  if (scopes.length !== 1 || scopes[0] !== BROWSER_SCOPE) {
    throw new AppError("SCOPE_REQUIRED", `需要 ${BROWSER_SCOPE}。`);
  }
  return {
    userId: claims.sub,
    principal: {
      kind: claims.principal_kind,
      id: claims.principal_id,
    },
    managedMcpId: claims.managed_mcp_id,
    installationId: claims.installation_id,
    expiresAt: new Date((claims.exp ?? 0) * 1000),
  };
}

export function mapBrowserServiceCode(code: unknown): PublicErrorCode {
  switch (code) {
    case "AUTH_REQUIRED":
      return "BROWSER_UNAVAILABLE";
    case "ACCESS_DENIED":
    case "SCOPE_REQUIRED":
    case "BROWSER_DISABLED":
    case "URL_NOT_ALLOWED":
    case "BROWSER_SESSION_NOT_FOUND":
    case "BROWSER_SESSION_EXPIRED":
    case "INVALID_ACTION":
    case "ELEMENT_NOT_FOUND":
    case "WAIT_TIMEOUT":
    case "RESPONSE_TOO_LARGE":
    case "RATE_LIMITED":
    case "NO_ACTIVE_SESSION":
      return code;
    default:
      return "BROWSER_UNAVAILABLE";
  }
}

export function sameToken(left: string, right: string): boolean {
  return constantTimeEqual(left, right);
}
