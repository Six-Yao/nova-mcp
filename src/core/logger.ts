import { Writable } from 'node:stream';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export type LogFields = Record<string, unknown>;

const SECRET_KEY_RE =
  /(password|passwd|secret|token|authorization|cookie|masterkey|connectionstring|database_?url|db_?url|dsn)/i;
const CASTGC_KEY_RE = /^castgc$|castgc[_-]?(sealed|value|cookie)?$/i;
const FINGERPRINT_KEY_RE = /fingerprint/i;

function shouldRedact(key: string): boolean {
  if (FINGERPRINT_KEY_RE.test(key)) return false;
  return SECRET_KEY_RE.test(key) || CASTGC_KEY_RE.test(key);
}

function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 500 ? `${value.slice(0, 500)}...` : value;
  }
  if (typeof value !== 'object') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack ? { stack: value.stack.split('\n').slice(0, 4).join('\n') } : {}),
    };
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = shouldRedact(key) ? '[redacted]' : redact(item, depth + 1);
  }
  return out;
}

export interface LogSink {
  write(chunk: string): unknown;
}

export class Logger {
  constructor(
    private readonly level: LogLevel = 'info',
    private readonly sink: LogSink = process.stderr,
    private readonly base: LogFields = {},
  ) {}

  child(fields: LogFields): Logger {
    return new Logger(this.level, this.sink, { ...this.base, ...fields });
  }

  debug(message: string, fields?: LogFields): void {
    this.write('debug', message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.write('info', message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.write('warn', message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.write('error', message, fields);
  }

  private write(level: LogLevel, message: string, fields?: LogFields): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return;
    const base = redact(this.base) as LogFields;
    const extra = fields ? (redact(fields) as LogFields) : {};
    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...base,
      ...extra,
    };
    try {
      this.sink.write(`${JSON.stringify(record)}\n`);
    } catch {
      // Logging must never take the process down.
    }
  }
}

export function parseLogLevel(value: string | undefined, fallback: LogLevel = 'info'): LogLevel {
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') return value;
  return fallback;
}

export function nullLogSink(): LogSink {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}
