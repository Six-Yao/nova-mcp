const MAX_RESPONSE_BYTES = 1024 * 1024;

export type BoxClientErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rejected"
  | "rate_limited"
  | "unavailable"
  | "invalid";

export class BoxClientError extends Error {
  constructor(
    readonly kind: BoxClientErrorKind,
    readonly status?: number,
  ) {
    super(`Box request failed (${kind})`);
    this.name = "BoxClientError";
  }
}

export interface BoxRepository {
  repoId: string;
  repoName: string;
}

export interface BoxRepoApiToken {
  repoId: string | null;
  appName: string;
  permission: string;
  token: string;
}

export interface BoxDirectoryEntry {
  type: unknown;
  name: unknown;
  size: unknown;
}

export interface BoxCreatedDirectory {
  name: string | null;
  parentDir: string | null;
}

export interface BoxClient {
  authenticate(username: string, password: string): Promise<string>;
  listRepositories(accountToken: string): Promise<BoxRepository[]>;
  createRepository(
    accountToken: string,
    name: string,
  ): Promise<BoxRepository>;
  listRepoApiTokens(
    accountToken: string,
    repoId: string,
  ): Promise<BoxRepoApiToken[]>;
  createRepoApiToken(
    accountToken: string,
    repoId: string,
    appName: string,
    permission: "rw",
  ): Promise<BoxRepoApiToken>;
  listDirectory(
    repoToken: string,
    path: string,
  ): Promise<BoxDirectoryEntry[]>;
  createDirectory(
    repoToken: string,
    path: string,
  ): Promise<BoxCreatedDirectory>;
  getUploadLink(repoToken: string, path: string): Promise<string>;
  getDownloadLink(repoToken: string, path: string): Promise<string>;
  deleteDirectory(repoToken: string, path: string): Promise<void>;
}

export interface NjuBoxClientOptions {
  baseUrl?: URL;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const DEFAULT_BOX_BASE_URL = new URL("https://box.nju.edu.cn/");
const DEFAULT_BOX_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function repositoryOf(
  value: unknown,
  fallbackName?: string,
): BoxRepository {
  if (!isRecord(value)) throw new BoxClientError("invalid");
  const repoId = nonEmptyString(value.repo_id) ?? nonEmptyString(value.id);
  const repoName =
    nonEmptyString(value.repo_name) ??
    nonEmptyString(value.name) ??
    fallbackName ??
    null;
  if (!repoId || !repoName) throw new BoxClientError("invalid");
  return { repoId, repoName };
}

function repositoryListOf(value: unknown): BoxRepository[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.repos)
      ? value.repos
      : null;
  if (!list) throw new BoxClientError("invalid");
  return list.map((entry) => repositoryOf(entry));
}

function repoApiTokenOf(value: unknown): BoxRepoApiToken {
  if (!isRecord(value)) throw new BoxClientError("invalid");
  const appName = nonEmptyString(value.app_name);
  const permission = nonEmptyString(value.permission);
  const token =
    nonEmptyString(value.api_token) ?? nonEmptyString(value.token);
  if (!appName || !permission || !token) {
    throw new BoxClientError("invalid");
  }
  const rawRepoId = value.repo_id;
  if (
    rawRepoId !== undefined &&
    rawRepoId !== null &&
    nonEmptyString(rawRepoId) === null
  ) {
    throw new BoxClientError("invalid");
  }
  return {
    repoId: rawRepoId == null ? null : nonEmptyString(rawRepoId),
    appName,
    permission,
    token,
  };
}

function repoApiTokenListOf(value: unknown): BoxRepoApiToken[] {
  if (!isRecord(value) || !Array.isArray(value.repo_api_tokens)) {
    throw new BoxClientError("invalid");
  }
  return value.repo_api_tokens.map(repoApiTokenOf);
}

function directoryListOf(value: unknown): BoxDirectoryEntry[] {
  if (!isRecord(value) || !Array.isArray(value.dirent_list)) {
    throw new BoxClientError("invalid");
  }
  return value.dirent_list.map((entry) => {
    if (!isRecord(entry)) throw new BoxClientError("invalid");
    return {
      type: entry.type,
      name: entry.name,
      size: entry.size,
    };
  });
}

function createdDirectoryOf(value: unknown): BoxCreatedDirectory {
  if (!isRecord(value)) {
    return { name: null, parentDir: null };
  }
  return {
    name: nonEmptyString(value.obj_name) ?? nonEmptyString(value.name),
    parentDir:
      nonEmptyString(value.parent_dir) ?? nonEmptyString(value.parentDir),
  };
}

function linkOf(value: unknown): string {
  const raw =
    typeof value === "string"
      ? value
      : isRecord(value) && typeof value.url === "string"
        ? value.url
        : null;
  if (!raw) throw new BoxClientError("invalid");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BoxClientError("invalid");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  ) {
    throw new BoxClientError("invalid");
  }
  return url.toString();
}

function kindForStatus(status: number): BoxClientErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500 || status === 408 || status === 425) {
    return "unavailable";
  }
  return "rejected";
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function readResponseText(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await cancelBody(response);
    throw new BoxClientError("invalid");
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new BoxClientError("invalid");
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof BoxClientError) throw error;
    throw new BoxClientError("unavailable");
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class NjuBoxClient implements BoxClient {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: URL;
  private readonly timeoutMs: number;

  constructor(options: NjuBoxClientOptions = {}) {
    const baseUrl = options.baseUrl ?? DEFAULT_BOX_BASE_URL;
    if (baseUrl.username || baseUrl.password) {
      throw new Error("Box base URL must not contain credentials");
    }
    if (
      baseUrl.protocol !== "https:" &&
      baseUrl.protocol !== "http:"
    ) {
      throw new Error("Box base URL must use http or https");
    }
    this.baseUrl = new URL(baseUrl.toString());
    this.baseUrl.search = "";
    this.baseUrl.hash = "";
    if (!this.baseUrl.pathname.endsWith("/")) {
      this.baseUrl.pathname += "/";
    }
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_BOX_TIMEOUT_MS;
  }

  async authenticate(username: string, password: string): Promise<string> {
    let response: Response;
    try {
      response = await this.request(
        this.endpoint("api2/auth-token/"),
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ username, password }).toString(),
        },
      );
    } catch (error) {
      // Seafile reports invalid credentials as a 400 instead of a 401.
      if (
        error instanceof BoxClientError &&
        error.kind === "rejected" &&
        error.status === 400
      ) {
        throw new BoxClientError("unauthorized", 400);
      }
      throw error;
    }
    const body = await this.readJson(response);
    const token = isRecord(body) ? nonEmptyString(body.token) : null;
    if (!token) throw new BoxClientError("unauthorized");
    return token;
  }

  async listRepositories(accountToken: string): Promise<BoxRepository[]> {
    const url = this.endpoint("api2/repos/");
    url.searchParams.set("type", "mine");
    const response = await this.request(url, {
      method: "GET",
      headers: this.authHeaders(accountToken),
    });
    return repositoryListOf(await this.readJson(response));
  }

  async createRepository(
    accountToken: string,
    name: string,
  ): Promise<BoxRepository> {
    const url = this.endpoint("api2/repos/");
    url.searchParams.set("from", "web");
    const response = await this.request(url, {
      method: "POST",
      headers: this.authHeaders(accountToken, true),
      body: JSON.stringify({ name, desc: "Nova file delivery" }),
    });
    return repositoryOf(await this.readJson(response), name);
  }

  async listRepoApiTokens(
    accountToken: string,
    repoId: string,
  ): Promise<BoxRepoApiToken[]> {
    const response = await this.request(
      this.endpoint(
        `api/v2.1/repos/${encodeURIComponent(repoId)}/repo-api-tokens/`,
      ),
      {
        method: "GET",
        headers: this.authHeaders(accountToken),
      },
    );
    return repoApiTokenListOf(await this.readJson(response));
  }

  async createRepoApiToken(
    accountToken: string,
    repoId: string,
    appName: string,
    permission: "rw",
  ): Promise<BoxRepoApiToken> {
    const response = await this.request(
      this.endpoint(
        `api/v2.1/repos/${encodeURIComponent(repoId)}/repo-api-tokens/`,
      ),
      {
        method: "POST",
        headers: this.authHeaders(accountToken, true),
        body: JSON.stringify({
          app_name: appName,
          permission,
        }),
      },
    );
    return repoApiTokenOf(await this.readJson(response));
  }

  async listDirectory(
    repoToken: string,
    path: string,
  ): Promise<BoxDirectoryEntry[]> {
    const url = this.endpoint("api/v2.1/via-repo-token/dir/");
    url.searchParams.set("path", path);
    const response = await this.request(url, {
      method: "GET",
      headers: this.authHeaders(repoToken),
    });
    return directoryListOf(await this.readJson(response));
  }

  async createDirectory(
    repoToken: string,
    path: string,
  ): Promise<BoxCreatedDirectory> {
    const url = this.endpoint("api/v2.1/via-repo-token/dir/");
    url.searchParams.set("path", path);
    const response = await this.request(url, {
      method: "POST",
      headers: this.authHeaders(repoToken, true),
      body: JSON.stringify({ operation: "mkdir" }),
    });
    const body = await this.readJson(response);
    return createdDirectoryOf(body);
  }

  async getUploadLink(repoToken: string, path: string): Promise<string> {
    const url = this.endpoint("api/v2.1/via-repo-token/upload-link/");
    url.searchParams.set("path", path);
    url.searchParams.set("from", "api");
    const response = await this.request(url, {
      method: "GET",
      headers: this.authHeaders(repoToken),
    });
    return linkOf(await this.readJson(response));
  }

  async getDownloadLink(repoToken: string, path: string): Promise<string> {
    const url = this.endpoint("api/v2.1/via-repo-token/download-link/");
    url.searchParams.set("path", path);
    const response = await this.request(url, {
      method: "GET",
      headers: this.authHeaders(repoToken),
    });
    return linkOf(await this.readJson(response));
  }

  async deleteDirectory(repoToken: string, path: string): Promise<void> {
    const url = this.endpoint("api/v2.1/via-repo-token/dir/");
    url.searchParams.set("path", path);
    const response = await this.request(url, {
      method: "DELETE",
      headers: this.authHeaders(repoToken),
    });
    await cancelBody(response);
  }

  private endpoint(relativePath: string): URL {
    return new URL(relativePath.replace(/^\/+/, ""), this.baseUrl);
  }

  private authHeaders(
    token: string,
    json = false,
  ): Record<string, string> {
    return {
      accept: "application/json",
      authorization: `Token ${token}`,
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BoxClientError("unavailable");
    }
    if (response.status >= 300 && response.status < 400) {
      await cancelBody(response);
      throw new BoxClientError("unavailable", response.status);
    }
    if (!response.ok) {
      const kind = kindForStatus(response.status);
      await cancelBody(response);
      throw new BoxClientError(kind, response.status);
    }
    return response;
  }

  private async readJson(response: Response): Promise<unknown> {
    const text = await readResponseText(response);
    if (text.trim().length === 0) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new BoxClientError("invalid");
    }
  }
}
