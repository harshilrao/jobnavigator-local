import { setTimeout as delay } from 'node:timers/promises';
import type { FetchJobsParams, FetchJobsResult, RawJob } from '@jobnavigator/shared';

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

/** Public employer feeds return entire boards; filter the same result set before paging. */
export function pageBoardJobs(jobs: RawJob[], params: FetchJobsParams): FetchJobsResult {
  const terms = params.query?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const location = params.location?.split(',')[0].trim().toLowerCase();
  const filtered = jobs.filter((job) => {
    const searchable = [job.title, job.company, job.location, job.description].filter(Boolean).join(' ').toLowerCase();
    return terms.every((term) => searchable.includes(term)) &&
      (!location || job.location?.toLowerCase().includes(location));
  });
  const offset = params.offset ?? 0;
  const end = offset + (params.limit ?? filtered.length);
  return { jobs: filtered.slice(offset, end), hasMore: filtered.length > end };
}
