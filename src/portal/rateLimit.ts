/**
 * In-memory sliding-window limiter for portal login attempts.
 *
 * This is deliberately per-process: it protects a single Node instance from
 * brute force and accidental loops. Cloud deployments behind multiple replicas
 * should add a shared limiter (Redis) at the reverse proxy or in this class.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowSeconds: number,
  ) {}

  consume(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const windowMs = this.windowSeconds * 1000;
    const cutoff = now - windowMs;
    let timestamps = this.hits.get(key);
    if (!timestamps) {
      timestamps = [];
      this.hits.set(key, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0]! <= cutoff) timestamps.shift();
    if (timestamps.length >= this.limit) {
      const waitMs = timestamps[0]! + windowMs - now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    timestamps.push(now);
    if (this.hits.size > 20_000) this.prune(cutoff);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(cutoff: number): void {
    for (const [key, timestamps] of this.hits) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1]! <= cutoff) {
        this.hits.delete(key);
      }
    }
  }
}
