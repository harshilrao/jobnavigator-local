import { JobSpyFilterSchema, type ScrapeSourceAdapter, type ScrapeSourceDescriptor } from '@jobnavigator/shared';
import { RateLimiter } from '../adapter';
import { fetchJobsViaJobSpy, isJobSpyConfigured, JOBSPY_SOURCES } from '../jobspy-bridge';

export type JobSpySource = typeof JOBSPY_SOURCES[number];

export function getJobSpyDescriptor(sourceId: JobSpySource): ScrapeSourceDescriptor {
  const google = sourceId === 'google';
  const glassdoor = sourceId === 'glassdoor';
  const supportsCountry = sourceId === 'indeed' || glassdoor;

  return {
    sourceId,
    supportsQuery: true,
    supportsCompany: false,
    supportsLocation: true,
    sourcePolicies: {
      rateLimitMs: 5000,
      concurrency: 1,
      timeoutMs: 120000,
      respectsRobots: false,
      requiresAuth: false,
    },
    configured: isJobSpyConfigured(),
    capabilities: {
      query: 'supported',
      location: 'supported',
      postedWithinHours: glassdoor || google ? 'limited' : 'supported',
      workArrangement: glassdoor ? 'unavailable' : 'limited',
      country: supportsCountry ? 'supported' : 'limited',
      provinceState: 'supported',
      jobType: google ? 'limited' : 'supported',
      easyApply: google || glassdoor ? 'unavailable' : 'supported',
      radiusKm: sourceId === 'linkedin' || google ? 'unavailable' : 'supported',
      experienceLevel: 'manual',
      seniority: 'manual',
      employmentType: 'manual',
      excludeKeywords: 'manual',
      excludeCompanies: 'manual',
    },
  };
}

const boardLimiter = new RateLimiter(5000);

/** Job board searches use a local, unauthenticated JobSpy process. */
export function createJobSpyAdapter(source: JobSpySource): ScrapeSourceAdapter {
  const descriptor = getJobSpyDescriptor(source);
  return {
    ...descriptor,
    async fetchJobs(params) {
      const filter = JobSpyFilterSchema.parse(params.filter ?? {});
      await boardLimiter.wait(params.signal);
      const result = await fetchJobsViaJobSpy({
        sources: [source],
        query: params.query,
        location: params.location,
        country: filter.country,
        resultsWanted: params.limit ?? 10,
        offset: params.offset ?? 0,
        fetchDescription: filter.fetchDescription ?? true,
        hoursOld: filter.postedWithinHours,
        jobType: filter.jobType,
        radiusKm: filter.radiusKm,
        remote: filter.workArrangement === 'remote',
        easyApply: filter.easyApply,
      }, params.signal, descriptor.sourcePolicies.timeoutMs);

      return {
        hasMore: result.hasMore,
        warning: result.warnings?.join('; '),
        jobs: result.jobs.map((job) => ({
          ...job,
          descriptionRetryAt: job.source === 'linkedin' && job.descriptionStatus === 'blocked' ? result.linkedinRetryAt : undefined,
          directJobUrl: job.directJobUrl ?? undefined,
          salary: job.salary ?? undefined,
          postedAt: job.postedAt ? new Date(job.postedAt) : undefined,
          jobType: job.jobType ?? undefined,
          isRemote: job.isRemote ?? undefined,
          workArrangement: job.isRemote === true ? 'remote' : undefined,
          emails: job.emails ?? undefined,
        })),
      };
    },
    async fetchDetail() {
      return null;
    },
  };
}

export function isJobSpySource(sourceId: string): sourceId is JobSpySource {
  return JOBSPY_SOURCES.some((source) => source === sourceId);
}
