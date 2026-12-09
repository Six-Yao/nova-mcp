import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Response as PlaywrightResponse,
} from "playwright-core";
import { BrowserError } from "./errors.js";
import { assertAllowedUrl } from "./policy.js";
import { cleanupTempDir, prepareTempDir } from "./temp.js";
import type {
  BrowserAction,
  BrowserActionResult,
  BrowserBackend,
  BrowserContextHandle,
  BrowserContextInput,
  BrowserElement,
  BrowserNetworkEvent,
  BrowserWait,
} from "./types.js";

const MAX_NETWORK_EVENTS = 100;
const MAX_ELEMENTS = 500;

export class PlaywrightBackend implements BrowserBackend {
  private readonly tempDir: string;
  private readonly executablePath: string | null;
  private initialized: Promise<void> | null = null;

  constructor(options: { tempDir?: string; executablePath?: string } = {}) {
    this.tempDir = options.tempDir ?? "/tmp/nova-browser";
    this.executablePath = options.executablePath ?? null;
  }

  async initialize(): Promise<void> {
    this.initialized ??= prepareTempDir(this.tempDir);
    await this.initialized;
  }

  async create(input: BrowserContextInput): Promise<BrowserContextHandle> {
    await this.initialize();
    const browser = await chromium.launch({
      headless: true,
      ...(this.executablePath ? { executablePath: this.executablePath } : {}),
      args: [
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions",
        "--disable-sync",
        "--metrics-recording-only",
        "--no-first-run",
        "--safebrowsing-disable-auto-update",
      ],
    });
    try {
      const context = await browser.newContext({
        acceptDownloads: false,
        serviceWorkers: "block",
        permissions: [],
      });
      await installSessionCookie(context, input);
      const allowedOrigins = new Set(input.allowedOrigins);
      await installOriginPolicy(context, allowedOrigins);
      const page = await context.newPage();
      page.setDefaultTimeout(input.limits.actionTimeoutMs);
      installPagePolicy(context, page);
      return new PlaywrightHandle(
        input.limits,
        input.authOrigin,
        browser,
        context,
        page,
        allowedOrigins,
      );
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    if (this.initialized) await this.initialized;
    await cleanupTempDir(this.tempDir);
  }
}

class PlaywrightHandle implements BrowserContextHandle {
  constructor(
    private readonly limits: BrowserContextInput["limits"],
    private readonly authOrigin: string,
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly allowedOrigins: ReadonlySet<string>,
  ) {}

  async action(action: BrowserAction): Promise<BrowserActionResult> {
    const network: BrowserNetworkEvent[] = [];
    const listener = (response: PlaywrightResponse): void => {
      if (network.length >= MAX_NETWORK_EVENTS) return;
      try {
        const url = new URL(response.url());
        if (!this.allowedOrigins.has(url.origin)) return;
        network.push({
          origin: url.origin,
          method: response.request().method().slice(0, 16),
          path: url.pathname.slice(0, 2048),
          status: response.status(),
        });
      } catch {
        // Ignore malformed URLs from the page.
      }
    };
    this.page.on("response", listener);
    try {
      const result = await this.dispatch(action);
      await this.ensureAuthenticated();
      return { ...result, network };
    } finally {
      this.page.off("response", listener);
    }
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
    await this.browser.close().catch(() => undefined);
  }

  private async dispatch(action: BrowserAction): Promise<BrowserActionResult> {
    switch (action.action) {
      case "navigate":
        return this.navigate(action.url, action.wait);
      case "click":
        return this.click(action.ref);
      case "fill":
        return this.fill(action.ref, action.value);
      case "press":
        return this.press(action.key);
      case "wait":
        await this.wait(action.wait);
        return this.pageState();
      case "snapshot":
        return this.snapshot(action.format ?? "both");
    }
  }

  private async navigate(
    value: string,
    wait?: BrowserWait,
  ): Promise<BrowserActionResult> {
    const url = assertAllowedUrl(value, this.allowedOrigins);
    try {
      await this.page.goto(url.toString(), {
        waitUntil: "domcontentloaded",
        timeout: this.limits.actionTimeoutMs,
      });
    } catch (error) {
      throw mapPlaywrightError(error, "BROWSER_UNAVAILABLE");
    }
    await this.ensureAuthenticated();
    if (wait) await this.wait(wait);
    return this.pageState();
  }

  private async click(ref: string): Promise<BrowserActionResult> {
    const locator = this.page.locator(`[data-nova-ref="${ref}"]`).first();
    try {
      if ((await locator.count()) === 0) {
        throw new BrowserError("ELEMENT_NOT_FOUND", "元素引用不存在或已失效。");
      }
      if (!(await locator.isVisible()) || !(await locator.isEnabled())) {
        throw new BrowserError("ELEMENT_NOT_FOUND", "元素不可见或不可用。");
      }
      await locator.click({ timeout: this.limits.actionTimeoutMs });
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw mapPlaywrightError(error, "ELEMENT_NOT_FOUND");
    }
    return this.pageState();
  }

  private async fill(ref: string, value: string): Promise<BrowserActionResult> {
    const locator = this.page.locator(`[data-nova-ref="${ref}"]`).first();
    try {
      if ((await locator.count()) === 0) {
        throw new BrowserError("ELEMENT_NOT_FOUND", "元素引用不存在或已失效。");
      }
      const inputType = await locator.evaluate((element) =>
        element instanceof HTMLInputElement ? element.type : null,
      );
      if (inputType === "file") {
        throw new BrowserError("INVALID_ACTION", "不允许上传文件。");
      }
      await locator.fill(value, { timeout: this.limits.actionTimeoutMs });
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw mapPlaywrightError(error, "ELEMENT_NOT_FOUND");
    }
    return this.pageState();
  }

  private async press(key: string): Promise<BrowserActionResult> {
    try {
      await this.page.keyboard.press(key);
    } catch (error) {
      throw mapPlaywrightError(error, "INVALID_ACTION");
    }
    return this.pageState();
  }

  private async wait(wait: BrowserWait): Promise<void> {
    const timeout = wait.timeoutMs ?? this.limits.actionTimeoutMs;
    try {
      if (wait.until === "selector") {
        await this.page.waitForSelector(wait.selector!, {
          state: "visible",
          timeout,
        });
      } else {
        await this.page.waitForLoadState(wait.until, { timeout });
      }
    } catch (error) {
      throw mapPlaywrightError(error, "WAIT_TIMEOUT");
    }
  }

  private async snapshot(
    format: "html" | "text" | "both",
  ): Promise<BrowserActionResult> {
    let snapshot: {
      html: string | null;
      text: string | null;
      elements: BrowserElement[];
      truncated: boolean;
    };
    try {
      snapshot = await this.page.evaluate(
        ({ format, maxElements }) => {
          const candidates = Array.from(
            document.querySelectorAll<HTMLElement>(
              [
                "a[href]",
                "button",
                "input",
                "textarea",
                "select",
                "summary",
                '[role="button"]',
                '[role="link"]',
                '[role="textbox"]',
                '[role="combobox"]',
                '[tabindex]:not([tabindex="-1"])',
                '[contenteditable="true"]',
              ].join(","),
            ),
          ).filter((element) => {
            const style = window.getComputedStyle(element);
            return style.display !== "none" && style.visibility !== "hidden";
          });
          document
            .querySelectorAll("[data-nova-ref]")
            .forEach((element) => element.removeAttribute("data-nova-ref"));
          const elements = candidates.slice(0, maxElements).map((element, index) => {
            const ref = `e${index + 1}`;
            element.setAttribute("data-nova-ref", ref);
            const tag = element.tagName.toLowerCase();
            const type =
              element instanceof HTMLInputElement
                ? element.type.toLowerCase()
                : null;
            const role =
              element.getAttribute("role") ||
              (tag === "a"
                ? "link"
                : tag === "button" || tag === "summary"
                  ? "button"
                  : tag === "select"
                    ? "combobox"
                    : tag === "textarea"
                      ? "textbox"
                      : tag === "input"
                        ? type === "checkbox"
                          ? "checkbox"
                          : type === "radio"
                            ? "radio"
                            : ["button", "submit", "reset"].includes(type ?? "")
                              ? "button"
                              : "textbox"
                        : tag);
            const labels =
              element instanceof HTMLInputElement ||
              element instanceof HTMLTextAreaElement ||
              element instanceof HTMLSelectElement
                ? Array.from(element.labels ?? [])
                    .map((label) => label.innerText)
                    .join(" ")
                : "";
            const name = (
              element.getAttribute("aria-label") ||
              labels ||
              (element instanceof HTMLInputElement ? element.value : "") ||
              element.getAttribute("placeholder") ||
              element.innerText ||
              element.getAttribute("title") ||
              element.getAttribute("alt") ||
              ""
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 200);
            return {
              ref,
              role,
              name,
              tag,
              disabled:
                (element as HTMLButtonElement).disabled === true ||
                element.getAttribute("aria-disabled") === "true",
            };
          });
          const clone = document.documentElement.cloneNode(true) as HTMLElement;
          clone
            .querySelectorAll("[data-nova-ref]")
            .forEach((element) => element.removeAttribute("data-nova-ref"));
          return {
            html: format === "text" ? null : clone.outerHTML,
            text: format === "html" ? null : document.body?.innerText ?? "",
            elements,
            truncated: candidates.length > maxElements,
          };
        },
        { format, maxElements: MAX_ELEMENTS },
      );
    } catch (error) {
      throw mapPlaywrightError(error, "BROWSER_UNAVAILABLE");
    }
    const state = await this.pageState();
    return {
      ...state,
      ...(snapshot.html === null ? {} : { html: snapshot.html }),
      ...(snapshot.text === null ? {} : { text: snapshot.text }),
      elements: snapshot.elements,
      truncated: snapshot.truncated,
    };
  }

  private async pageState(): Promise<BrowserActionResult> {
    return {
      url: this.page.url(),
      title: await this.page.title().catch(() => ""),
    };
  }

  private async ensureAuthenticated(): Promise<void> {
    let current: URL;
    try {
      current = new URL(this.page.url());
    } catch {
      return;
    }
    if (
      current.origin === this.authOrigin &&
      current.pathname.startsWith("/authserver/login")
    ) {
      throw new BrowserError("NO_ACTIVE_SESSION", "南京大学会话已失效。");
    }
  }
}

async function installSessionCookie(
  context: BrowserContext,
  input: BrowserContextInput,
): Promise<void> {
  const auth = new URL(input.authOrigin);
  await context.addCookies([
    {
      name: "CASTGC",
      value: input.castgc,
      domain: auth.hostname,
      path: "/",
      secure: auth.protocol === "https:",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function installOriginPolicy(
  context: BrowserContext,
  allowedOrigins: ReadonlySet<string>,
): Promise<void> {
  await context.route("**/*", async (route) => {
    let url: URL;
    try {
      url = new URL(route.request().url());
    } catch {
      await route.abort("blockedbyclient");
      return;
    }
    if (url.protocol === "data:" || url.protocol === "blob:") {
      await route.continue();
      return;
    }
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !allowedOrigins.has(url.origin)
    ) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  await context.routeWebSocket(
    () => true,
    (socket) => {
      try {
        if (allowedOrigins.has(new URL(socket.url()).origin)) {
          socket.connectToServer();
        } else {
          void socket
            .close({ code: 1008, reason: "origin not allowed" })
            .catch(() => undefined);
        }
      } catch {
        void socket
          .close({ code: 1008, reason: "origin not allowed" })
          .catch(() => undefined);
      }
    },
  );
}

function installPagePolicy(
  context: BrowserContext,
  page: Page,
): void {
  context.on("page", (popup) => {
    if (popup !== page) void popup.close().catch(() => undefined);
  });
  page.on("download", (download) => {
    void download.cancel().catch(() => undefined);
  });
}

function mapPlaywrightError(error: unknown, fallback: "BROWSER_UNAVAILABLE" | "ELEMENT_NOT_FOUND" | "WAIT_TIMEOUT" | "INVALID_ACTION"): BrowserError {
  if (error instanceof BrowserError) return error;
  const name =
    error && typeof error === "object" && "name" in error
      ? String(error.name)
      : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "TimeoutError" || /timeout/i.test(message)) {
    return new BrowserError(
      fallback === "ELEMENT_NOT_FOUND" ? "ELEMENT_NOT_FOUND" : "WAIT_TIMEOUT",
      "浏览器操作超时。",
      { cause: error },
    );
  }
  if (/not visible|not enabled|not attached|strict mode violation/i.test(message)) {
    return new BrowserError("ELEMENT_NOT_FOUND", "元素不可用。", {
      cause: error,
    });
  }
  return new BrowserError(fallback, "浏览器操作失败。", { cause: error });
}

