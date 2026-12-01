import {
  type FetchJobsParams,
  type FetchJobsResult,
  type JobDetail,
  type RawJob,
  type ScrapeSource,
  type ScrapeSourceAdapter,
  type SourcePolicies,
} from '@jobnavigator/shared';
import { pageBoardJobs, RateLimiter } from '../adapter';

const ASHBY_SOURCE: ScrapeSource = 'ashby';

/**
 * Ashby adapter.
 *
 * Ashby exposes a public job board API:
 *   GET https://api.ashbyhq.com/posting-api/job-board/{boardName}
 *   Body: { jobBoardId: string, includeJobs: boolean, includeContent: boolean }
 *
 * Requires a jobBoardId (the employer's Ashby job board identifier).
 * Does not bypass CAPTCHA, login, or anti-bot defenses. Respects rate limits
 * and timeouts.
 */
export class AshbyAdapter implements ScrapeSourceAdapter {
  readonly sourceId = ASHBY_SOURCE as ScrapeSource;
  readonly supportsQuery = false; // client-side filtering
  readonly supportsCompany = false; // board is per-employer
  readonly supportsLocation = false; // client-side filtering
  readonly sourcePolicies: SourcePolicies = {
    rateLimitMs: 2000,
    concurrency: 2,
    timeoutMs: 15000,
    respectsRobots: true,
    requiresAuth: false,
  };
  readonly configured = true; // Always configured when instantiated with jobBoardId

  private readonly jobBoardId: string;
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;

  constructor(jobBoardId: string, baseUrl?: string) {
    this.jobBoardId = jobBoardId;
    this.baseUrl = baseUrl ?? 'https://api.ashbyhq.com';
    this.limiter = new RateLimiter(this.sourcePolicies.rateLimitMs);
  }

  async fetchJobs(params: FetchJobsParams): Promise<FetchJobsResult> {
    await this.limiter.wait(params.signal);
    const signal = AbortSignal.any([params.signal, AbortSignal.timeout(this.sourcePolicies.timeoutMs)]);
    const response = await fetch(`${this.baseUrl}/posting-api/job-board/${encodeURIComponent(this.jobBoardId)}`, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Ashby API returned ${response.status}`);

    const data = await response.json() as { jobs?: {
      id?: string;
      title: string;
      jobUrl: string;
      applyUrl?: string;
      location?: string;
      descriptionPlain?: string;
      publishedAt?: string;
      isListed?: boolean;
    }[] };
    const jobs: RawJob[] = (data.jobs ?? []).filter((job) => job.isListed !== false).map((job) => ({
      sourceJobId: job.id ?? job.jobUrl.split('/').filter(Boolean).at(-1) ?? job.jobUrl,
      title: job.title,
      company: this.jobBoardId,
      location: job.location,
      url: job.jobUrl,
      directJobUrl: job.applyUrl,
      description: job.descriptionPlain,
      descriptionStatus: job.descriptionPlain ? 'complete' : 'missing',
      postedAt: job.publishedAt ? new Date(job.publishedAt) : undefined,
    }));
    return pageBoardJobs(jobs, params);
  }

  async fetchDetail(sourceJobId: string): Promise<JobDetail | null> {
    // Ashby detail is available via the same job-board endpoint with content.
    // Reuse the listing to find the specific job to avoid an extra API call.
    try {
      const result = await this.fetchJobs({
        signal: new AbortController().signal,
        limit: 1000,
      });
      const job = result.jobs.find((j) => j.sourceJobId === sourceJobId);
      if (!job) return null;

      return {
        sourceJobId: job.sourceJobId,
        title: job.title,
        company: job.company,
        description: job.description ?? '',
        descriptionStatus: job.descriptionStatus ?? 'missing',
        location: job.location,
        applyUrl: job.directJobUrl ?? job.url,
      };
    } catch {
      return null;
    }
  }
}

export function createAshbyAdapter(jobBoardId: string, baseUrl?: string): AshbyAdapter {
  return new AshbyAdapter(jobBoardId, baseUrl);
}
