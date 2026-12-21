import type { Redis } from 'ioredis';

/**
 * HubSpot allows Marketplace apps 110 requests per 10 seconds per installing account; we stay
 * under it. `acquire` returns 0 when the call may go ahead, otherwise how long to wait.
 */
export interface RateLimiter {
  acquire(portalId: bigint, cost?: number): Promise<number>;
}

export const WINDOW_MS = 10_000;
export const DEFAULT_LIMIT = 100;

export class MemoryRateLimiter implements RateLimiter {
  private windows = new Map<string, { start: number; used: number }>();
  constructor(
    private readonly limit = DEFAULT_LIMIT,
    private readonly now: () => number = Date.now,
  ) {}
  async acquire(portalId: bigint, cost = 1): Promise<number> {
    const t = this.now();
    const key = portalId.toString();
    let w = this.windows.get(key);
    if (!w || t - w.start >= WINDOW_MS) {
      w = { start: t, used: 0 };
      this.windows.set(key, w);
    }
    if (w.used + cost > this.limit) return w.start + WINDOW_MS - t;
    w.used += cost;
    return 0;
  }
}

/** Fixed window shared by every worker process, keyed per HubSpot portal. */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly limit = DEFAULT_LIMIT,
  ) {}
  async acquire(portalId: bigint, cost = 1): Promise<number> {
    const now = Date.now();
    const window = Math.floor(now / WINDOW_MS);
    const key = `rl:hubspot:${portalId}:${window}`;
    const used = await this.redis.incrby(key, cost);
    if (used === cost) await this.redis.pexpire(key, WINDOW_MS * 2);
    if (used > this.limit) return (window + 1) * WINDOW_MS - now;
    return 0;
  }
}
