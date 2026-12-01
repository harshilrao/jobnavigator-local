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

const LEVER_SOURCE: ScrapeSource = 'lever';

/**
 * Lever adapter.
 *
 * Lever exposes a public postings API:
 *   GET https://api.lever.co/v0/postings/{company}?mode=json
 *   GET https://api.lever.co/v0/postings/{company}/{job_id}?mode=json
 *
 * Requires a company identifier (the Lever subdomain for the employer).
 * Does not bypass CAPTCHA, login, or anti-bot defenses. Respects rate limits
 * and timeouts.
 */
export class LeverAdapter implements ScrapeSourceAdapter {
  readonly sourceId = LEVER_SOURCE as ScrapeSource;
  readonly supportsQuery = false; // Lever listing returns all postings; filter client-side
  readonly supportsCompany = true;
  readonly supportsLocation = false; // client-side filtering
  readonly sourcePolicies: SourcePolicies = {
    rateLimitMs: 2000,
    concurrency: 2,
    timeoutMs: 15000,
    respectsRobots: true,
    requiresAuth: false,
  };
  readonly configured = true; // Always configured when instantiated with company

  private readonly company: string;
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;

  constructor(company: string, baseUrl?: string) {
    this.company = company;
    this.baseUrl = baseUrl ?? 'https://api.lever.co/v0';
    this.limiter = new RateLimiter(this.sourcePolicies.rateLimitMs);
  }

  async fetchJobs(params: FetchJobsParams): Promise<FetchJobsResult> {
    await this.limiter.wait(params.signal);

    const signal = AbortSignal.any([params.signal, AbortSignal.timeout(this.sourcePolicies.timeoutMs)]);

    try {
      const url = new URL(`${this.baseUrl}/postings/${encodeURIComponent(this.company)}`);
      url.searchParams.set('mode', 'json');

      const response = await fetch(url.toString(), {
        signal,
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`Lever API returned ${response.status}`);
      }

      const data = await response.json();

      const jobs: RawJob[] = (Array.isArray(data) ? data : []).map((j: unknown) => {
        const job = j as {
          id: string;
          text: string;
          hostedUrl?: string;
          hostUrl?: string;
          applyUrl?: string;
          descriptionPlain?: string;
          createdAt: number;
          categories?: {
            location?: string;
            department?: string;
            team?: string;
          };
          plainTextContent?: string;
          [key: string]: unknown;
        };
        return {
          sourceJobId: job.id,
          title: job.text ?? '',
          company: this.company,
          location: job.categories?.location ?? undefined,
          url: job.hostedUrl ?? job.hostUrl ?? job.applyUrl ?? '',
          directJobUrl: job.applyUrl,
          description: job.descriptionPlain ?? job.plainTextContent,
          descriptionStatus: job.descriptionPlain || job.plainTextContent ? 'complete' : 'missing',
          postedAt: job.createdAt ? new Date(job.createdAt) : undefined,
        };
      });

      return pageBoardJobs(jobs, params);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      throw new Error(`Lever fetchJobs failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async fetchDetail(sourceJobId: string): Promise<JobDetail | null> {
    await this.limiter.wait();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.sourcePolicies.timeoutMs);

    try {
      const response = await fetch(
        `${this.baseUrl}/postings/${encodeURIComponent(this.company)}/${encodeURIComponent(sourceJobId)}?mode=json`,
        { signal: controller.signal, headers: { Accept: 'application/json' } },
      );

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Lever detail API returned ${response.status}`);
      }

      const data = await response.json();
      const job = data as {
        id: string;
        text: string;
        hostedUrl?: string;
        hostUrl?: string;
        applyUrl?: string;
        descriptionPlain?: string;
        plainTextContent?: string;
        categories?: { location?: string };
      };

      return {
        sourceJobId: job.id,
        title: job.text ?? '',
        company: this.company,
        description: job.descriptionPlain ?? job.plainTextContent ?? '',
        descriptionStatus: job.descriptionPlain || job.plainTextContent ? 'complete' : 'missing',
        location: job.categories?.location ?? undefined,
        applyUrl: job.applyUrl ?? job.hostedUrl ?? job.hostUrl,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function createLeverAdapter(company: string, baseUrl?: string): LeverAdapter {
  return new LeverAdapter(company, baseUrl);
}
