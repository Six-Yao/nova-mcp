import type { Principal } from "../core/api.js";

export type BrowserWaitUntil =
  | "domcontentloaded"
  | "load"
  | "networkidle"
  | "selector";

export interface BrowserWait {
  until: BrowserWaitUntil;
  selector?: string;
  timeoutMs?: number;
}

export type BrowserAction =
  | { action: "navigate"; url: string; wait?: BrowserWait }
  | { action: "click"; ref: string }
  | { action: "fill"; ref: string; value: string }
  | { action: "press"; key: string }
  | { action: "wait"; wait: BrowserWait }
  | { action: "snapshot"; format?: "html" | "text" | "both" };

export interface BrowserElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  disabled: boolean;
}

export interface BrowserNetworkEvent {
  origin: string;
  method: string;
  path: string;
  status: number;
}

export interface BrowserActionResult {
  url?: string;
  title?: string;
  html?: string;
  text?: string;
  elements?: BrowserElement[];
  truncated?: boolean;
  network?: BrowserNetworkEvent[];
}

export interface BrowserSessionLimits {
  maxLifetimeMs: number;
  idleTtlMs: number;
  heartbeatTimeoutMs: number;
  maxActions: number;
  maxResponseBytes: number;
  actionTimeoutMs: number;
}

export interface BrowserCreateSessionInput {
  sessionId: string;
  userId: string;
  castgc: string;
  authOrigin: string;
  allowedOrigins: string[];
  limits: BrowserSessionLimits;
}

export interface BrowserSessionInfo {
  expiresAt: Date;
}

export interface BrowserClient {
  create(input: BrowserCreateSessionInput): Promise<BrowserSessionInfo>;
  action(sessionId: string, action: BrowserAction): Promise<BrowserActionResult>;
  heartbeat(sessionId: string): Promise<void>;
  close(sessionId: string, reason: string): Promise<void>;
}

export interface BrowserTokenGrant {
  userId: string;
  principal: Principal;
  managedMcpId: string;
  installationId: string;
  expiresAt: Date;
}

