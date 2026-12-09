export const BROWSER_ERROR_CODES = [
  "INVALID_ACTION",
  "URL_NOT_ALLOWED",
  "BROWSER_SESSION_NOT_FOUND",
  "BROWSER_SESSION_EXPIRED",
  "ELEMENT_NOT_FOUND",
  "WAIT_TIMEOUT",
  "RESPONSE_TOO_LARGE",
  "RATE_LIMITED",
  "BROWSER_UNAVAILABLE",
  "NO_ACTIVE_SESSION",
  "AUTH_REQUIRED",
  "INVALID_REQUEST",
  "PAYLOAD_TOO_LARGE",
  "INTERNAL",
] as const;

export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number];

const STATUS: Record<BrowserErrorCode, number> = {
  INVALID_ACTION: 400,
  URL_NOT_ALLOWED: 403,
  BROWSER_SESSION_NOT_FOUND: 404,
  BROWSER_SESSION_EXPIRED: 410,
  ELEMENT_NOT_FOUND: 400,
  WAIT_TIMEOUT: 504,
  RESPONSE_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  BROWSER_UNAVAILABLE: 502,
  NO_ACTIVE_SESSION: 403,
  AUTH_REQUIRED: 401,
  INVALID_REQUEST: 400,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL: 500,
};

export class BrowserError extends Error {
  readonly status: number;

  constructor(
    readonly code: BrowserErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "BrowserError";
    this.status = STATUS[code];
  }
}

export function asBrowserError(error: unknown): BrowserError {
  if (error instanceof BrowserError) return error;
  return new BrowserError("INTERNAL", "浏览器内部错误。", { cause: error });
}
