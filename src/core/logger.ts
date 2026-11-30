import { asAppError } from "./errors.js";

export interface LogFields {
  [key: string]: unknown;
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const REDACTED = "[redacted]";
const SECRET_KEY = /(authorization|cookie|token|secret|password|castgc|castgc_envelope|assertion|master.?key|code_verifier)/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Error) {
    const appError = asAppError(value);
    return {
      name: appError.name,
      code: appError.code,
      message: appError.expose ? appError.message : "internal error",
    };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    output[key] = SECRET_KEY.test(key) ? REDACTED : redact(child, depth + 1);
  }
  return output;
}

export function createLogger(
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  function emit(level: string, message: string, fields?: LogFields): void {
    write(
      JSON.stringify({
        time: new Date().toISOString(),
        level,
        message,
        ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
      }),
    );
  }
  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

export function createSilentLogger(): Logger {
  return createLogger(() => undefined);
}
