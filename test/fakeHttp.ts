import { Readable, Writable } from "node:stream";

export class FakeResponse extends Writable {
  statusCode = 200;
  headersSent = false;
  readonly headers: Record<string, string | string[]> = {};
  readonly chunks: Buffer[] = [];

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers[name.toLowerCase()] = Array.isArray(value)
      ? [...value]
      : String(value);
    return this;
  }

  getHeader(name: string): string | string[] | undefined {
    return this.headers[name.toLowerCase()];
  }

  writeHead(status: number, headers: Record<string, string> = {}): this {
    this.statusCode = status;
    this.headersSent = true;
    for (const [name, value] of Object.entries(headers)) {
      this.headers[name.toLowerCase()] = value;
    }
    return this;
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  override end(callback?: () => void): this {
    super.end(callback);
    return this;
  }

  body(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }

  json<T>(): T {
    return JSON.parse(this.body()) as T;
  }
}

export function fakeIncoming(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body = "",
): Readable {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(request, {
    method,
    url,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  });
  return request;
}

export async function finish(response: Writable): Promise<void> {
  if (response.writableEnded) return;
  await new Promise<void>((resolve) => response.once("finish", resolve));
}
