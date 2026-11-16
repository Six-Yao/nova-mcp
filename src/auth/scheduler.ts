import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { SessionStore } from '../persistence/api.js';
import type { Logger } from '../core/api.js';
import type { SessionService } from './sessionService.js';
import type { TickResult } from './types.js';

export interface KeepaliveSchedulerOptions {
  store: SessionStore;
  service: SessionService;
  logger: Logger;
  batchSize: number;
  tickSeconds: number;
  leaseSeconds: number;
  workerId?: string;
}

const ZERO: TickResult = { claimed: 0, verified: 0, invalid: 0, retried: 0 };

/**
 * Lease-based keepalive. Multiple replicas can run this: SKIP LOCKED ensures a
 * session is checked once per interval, and a crashed replica's lease expires.
 */
export class KeepaliveScheduler {
  private readonly store: SessionStore;
  private readonly service: SessionService;
  private readonly logger: Logger;
  private readonly batchSize: number;
  private readonly tickMs: number;
  private readonly leaseSeconds: number;
  readonly workerId: string;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(options: KeepaliveSchedulerOptions) {
    this.store = options.store;
    this.service = options.service;
    this.logger = options.logger;
    this.batchSize = Math.max(options.batchSize, 1);
    this.tickMs = Math.max(options.tickSeconds, 1) * 1000;
    this.leaseSeconds = Math.max(options.leaseSeconds, 30);
    this.workerId = options.workerId ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.logger.info('keepalive scheduler started', {
      workerId: this.workerId,
      tickSeconds: this.tickMs / 1000,
      batchSize: this.batchSize,
      leaseSeconds: this.leaseSeconds,
    });
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error('keepalive tick failed', { error });
      });
    }, this.tickMs);
    this.timer.unref();
    void this.tick().catch((error: unknown) => {
      this.logger.error('initial keepalive tick failed', { error });
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + 30_000;
    while (this.running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.logger.info('keepalive scheduler stopped', { workerId: this.workerId });
  }

  async tick(): Promise<TickResult> {
    if (this.running) return { ...ZERO };
    this.running = true;
    const result: TickResult = { ...ZERO };
    try {
      for (let index = 0; index < this.batchSize; index += 1) {
        if (this.stopped) break;
        const session = await this.store.claimDueSession(this.workerId, this.leaseSeconds);
        if (!session) break;
        result.claimed += 1;
        const outcome = await this.service.refreshSession(session, this.workerId);
        if (outcome === 'valid') result.verified += 1;
        else if (outcome === 'invalid') result.invalid += 1;
        else result.retried += 1;
      }
    } finally {
      this.running = false;
    }
    if (result.claimed > 0) this.logger.info('keepalive tick', { ...result });
    return result;
  }
}
