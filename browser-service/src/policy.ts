import { BrowserError } from "./errors.js";
import type { BrowserAction, BrowserWait } from "./types.js";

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

export function assertSessionId(value: unknown): string {
  if (!isSessionId(value)) {
    throw new BrowserError("BROWSER_SESSION_NOT_FOUND", "浏览器会话不存在。");
  }
  return value;
}

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

export function normalizeOrigin(value: unknown): string {
  if (typeof value !== "string") {
    throw new BrowserError("INVALID_REQUEST", "origin 格式不正确。");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserError("INVALID_REQUEST", "origin 格式不正确。");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new BrowserError("INVALID_REQUEST", "origin 格式不正确。");
  }
  return url.origin;
}

export function assertAllowedUrl(
  value: string,
  allowed: ReadonlySet<string>,
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserError("URL_NOT_ALLOWED", "URL 不在允许范围内。");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    !allowed.has(url.origin)
  ) {
    throw new BrowserError("URL_NOT_ALLOWED", "URL 不在允许范围内。");
  }
  return url;
}

function parseWait(value: unknown): BrowserWait {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BrowserError("INVALID_ACTION", "wait 必须为对象。");
  }
  const wait = value as Record<string, unknown>;
  const until = wait.until;
  if (
    until !== "domcontentloaded" &&
    until !== "load" &&
    until !== "networkidle" &&
    until !== "selector"
  ) {
    throw new BrowserError("INVALID_ACTION", "wait.until 不受支持。");
  }
  let selector: string | undefined;
  if (until === "selector") {
    if (
      typeof wait.selector !== "string" ||
      wait.selector.length === 0 ||
      wait.selector.length > MAX_SELECTOR_LENGTH
    ) {
      throw new BrowserError("INVALID_ACTION", "wait.selector 格式不正确。");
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
      throw new BrowserError("INVALID_ACTION", "wait.timeoutMs 必须在 100-30000 之间。");
    }
    timeoutMs = wait.timeoutMs;
  }
  return {
    until,
    ...(selector ? { selector } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
}

function parseRef(value: unknown): string {
  if (typeof value !== "string" || !REF_PATTERN.test(value)) {
    throw new BrowserError("INVALID_ACTION", "ref 格式不正确。");
  }
  return value;
}

export function parseAction(value: unknown): BrowserAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BrowserError("INVALID_ACTION", "动作必须为对象。");
  }
  const action = value as Record<string, unknown>;
  switch (action.action) {
    case "navigate": {
      if (
        typeof action.url !== "string" ||
        action.url.length === 0 ||
        action.url.length > MAX_URL_LENGTH
      ) {
        throw new BrowserError("INVALID_ACTION", "navigate.url 格式不正确。");
      }
      return {
        action: "navigate",
        url: action.url,
        ...(action.wait === undefined ? {} : { wait: parseWait(action.wait) }),
      };
    }
    case "click":
      return { action: "click", ref: parseRef(action.ref) };
    case "fill": {
      if (typeof action.value !== "string" || action.value.length > MAX_FILL_LENGTH) {
        throw new BrowserError("INVALID_ACTION", "fill.value 格式不正确。");
      }
      return {
        action: "fill",
        ref: parseRef(action.ref),
        value: action.value,
      };
    }
    case "press":
      if (typeof action.key !== "string" || !PRESS_KEYS.has(action.key)) {
        throw new BrowserError("INVALID_ACTION", "press.key 不受支持。");
      }
      return { action: "press", key: action.key };
    case "wait":
      return { action: "wait", wait: parseWait(action.wait) };
    case "snapshot": {
      const format = action.format ?? "both";
      if (format !== "html" && format !== "text" && format !== "both") {
        throw new BrowserError("INVALID_ACTION", "snapshot.format 不受支持。");
      }
      return { action: "snapshot", format };
    }
    default:
      throw new BrowserError("INVALID_ACTION", "动作不受支持。");
  }
}
