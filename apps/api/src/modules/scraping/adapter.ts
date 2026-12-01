import { setTimeout as delay } from 'node:timers/promises';

export class RateLimiter {
  private nextSlot = 0;
  constructor(private readonly minIntervalMs: number) {}

  async wait(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.minIntervalMs;
    if (slot > now) await delay(slot - now, undefined, { signal });
  }
}
