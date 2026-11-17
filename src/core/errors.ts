export type NovaErrorCode =
  | 'CONFIG_INVALID'
  | 'DB_MIGRATION_FAILED'
  | 'DB_NOT_PROVISIONED'
  | 'AUTH_REQUIRED'
  | 'ACCESS_DENIED'
  | 'SESSION_REQUIRED'
  | 'NO_ACTIVE_SESSION'
  | 'SESSION_SECRET_CORRUPT'
  | 'CAS_UNREACHABLE'
  | 'CAS_PROTOCOL_ERROR'
  | 'CAS_CAPTCHA_FAILED'
  | 'CAS_LOGIN_REJECTED'
  | 'CAS_CASTGC_INVALID'
  | 'CAS_SERVICE_REJECTED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'PORTAL_DISABLED'
  | 'CAS_LOGIN_FAILED'
  | 'INTERNAL_ERROR';

export interface PublicError {
  code: NovaErrorCode;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export class NovaError extends Error {
  readonly code: NovaErrorCode;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(
    code: NovaErrorCode,
    message: string,
    options: { retryable?: boolean; details?: unknown; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'NovaError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.details !== undefined) this.details = options.details;
  }
}

export function isNovaError(error: unknown): error is NovaError {
  return error instanceof NovaError;
}

/**
 * Convert an arbitrary thrown value into a shape that is safe to hand to an
 * MCP client. Database errors, stack traces and secrets never cross this line.
 */
export function toPublicError(error: unknown): PublicError {
  if (error instanceof NovaError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return {
      code: 'CAS_UNREACHABLE',
      message: 'Request to the CAS server timed out.',
      retryable: true,
    };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: 'Unexpected internal error. Check the server logs for details.',
    retryable: false,
  };
}

export function configError(message: string): NovaError {
  return new NovaError('CONFIG_INVALID', message);
}
