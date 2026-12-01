import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { fetchJobsViaJobSpy, fetchLinkedInDescription, type JobSpyWorkerInput } from '../src/modules/scraping/jobspy-bridge';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

function workerReply(payload: object) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    kill: vi.fn(),
    stdin: Object.assign(new EventEmitter(), {
      end(line: string) {
        const { requestId } = JSON.parse(line);
        queueMicrotask(() => {
          stdout.write(JSON.stringify({ version: 1, requestId, jobs: [], hasMore: false, error: null, ...payload }));
          child.emit('close', 0);
        });
      },
    }),
  });
  spawn.mockReturnValueOnce(child);
}

const search = (source: JobSpyWorkerInput['sources'][number]): JobSpyWorkerInput => ({
  sources: [source], query: 'engineer', resultsWanted: 10, offset: 0, fetchDescription: true,
});

it('shares one LinkedIn cooldown across searches and queued retries while allowing other sources', async () => {
  const start = Date.now();
  const now = vi.spyOn(Date, 'now').mockReturnValue(start);
  vi.stubEnv('JOBSPY_PYTHON', process.execPath);
  const signal = new AbortController().signal;
  const listing = 'https://www.linkedin.com/jobs/view/123';
  try {
    workerReply({ linkedinRetryAfterSeconds: 120, error: 'linkedin: response status code 429' });
    const searchResult = fetchJobsViaJobSpy(search('linkedin'), signal, 2000);
    const queuedRetry = fetchLinkedInDescription(listing, signal);
    await expect(searchResult).rejects.toThrow('Try again in 2 minutes');
    await expect(queuedRetry).resolves.toEqual({
      description: '', descriptionStatus: 'blocked', descriptionRetryAt: new Date(start + 120_000),
    });
    await expect(fetchJobsViaJobSpy(search('linkedin'), signal, 2000)).rejects.toThrow('rate-limiting');
    expect(spawn).toHaveBeenCalledTimes(1);

    workerReply({});
    await expect(fetchJobsViaJobSpy(search('indeed'), signal, 2000)).resolves.toMatchObject({ jobs: [] });
    expect(spawn).toHaveBeenCalledTimes(2);

    now.mockReturnValue(start + 121_000);
    workerReply({ detail: { description: 'Maintain pipelines.', descriptionStatus: 'complete' } });
    await expect(fetchLinkedInDescription(listing, signal)).resolves.toMatchObject({
      description: 'Maintain pipelines.', descriptionStatus: 'complete',
    });
    expect(spawn).toHaveBeenCalledTimes(3);
  } finally {
    now.mockRestore();
    vi.unstubAllEnvs();
  }
});
