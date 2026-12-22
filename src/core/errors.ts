export const PUBLIC_ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_PARAMS",
  "INVALID_CLIENT",
  "INVALID_GRANT",
  "INVALID_REQUEST",
  "AUTH_REQUIRED",
  "ACCESS_DENIED",
  "NO_ACTIVE_SESSION",
  "SCOPE_REQUIRED",
  "RESOURCE_NOT_FOUND",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "UNSUPPORTED_MEDIA_TYPE",
  "PAYLOAD_TOO_LARGE",
  "BOX_NOT_CONNECTED",
  "UPSTREAM_UNAVAILABLE",
  "RATE_LIMITED",
  "INTERNAL",
] as const;

export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number];

export interface PublicErrorBody {
  error: {
    code: PublicErrorCode;
    message: string;
    requestId: string;
  };
}

const STATUS_BY_CODE: Record<PublicErrorCode, number> = {
  INVALID_INPUT: 400,
  INVALID_PARAMS: 400,
  INVALID_CLIENT: 401,
  INVALID_GRANT: 400,
  INVALID_REQUEST: 400,
  AUTH_REQUIRED: 401,
  ACCESS_DENIED: 403,
  NO_ACTIVE_SESSION: 403,
  SCOPE_REQUIRED: 403,
  RESOURCE_NOT_FOUND: 404,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PAYLOAD_TOO_LARGE: 413,
  BOX_NOT_CONNECTED: 424,
  UPSTREAM_UNAVAILABLE: 424,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: PublicErrorCode;
  readonly status: number;
  readonly expose: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: PublicErrorCode,
    message: string,
    options: { expose?: boolean; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.expose = options.expose ?? true;
    this.details = options.details;
  }
}

export function asAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError("INTERNAL", "服务器内部错误。", { expose: false, cause: error });
}

export function publicError(error: unknown, requestId: string): PublicErrorBody {
  const appError = asAppError(error);
  return {
    error: {
      code: appError.code,
      message: appError.expose ? appError.message : "服务器内部错误。",
      requestId,
    },
  };
}

export function statusForError(error: unknown): number {
  return asAppError(error).status;
}
