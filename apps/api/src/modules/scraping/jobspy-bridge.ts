import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const JOBSPY_SOURCES = ['linkedin', 'indeed', 'glassdoor', 'zip_recruiter', 'google'] as const;

const workerDir = [5, 6]
  .map((parents) => resolve(dirname(fileURLToPath(import.meta.url)), '../'.repeat(parents), 'workers/jobspy'))
  .find((directory) => existsSync(join(directory, 'worker.py')));

function workerPaths() {
  const python = process.env.JOBSPY_PYTHON || (workerDir && join(
    workerDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  ));
  return { python, script: workerDir && join(workerDir, 'worker.py') };
}

export function isJobSpyConfigured(): boolean {
  const { python, script } = workerPaths();
  return Boolean(python && existsSync(python) && script);
}

const workerInputSchema = z.object({
  sources: z.array(z.enum(JOBSPY_SOURCES)).min(1),
  query: z.string().optional(),
  location: z.string().optional(),
  country: z.enum(['USA', 'CAN', 'IND']).optional(),
  resultsWanted: z.number().int().positive().max(100).default(10),
  offset: z.number().int().nonnegative().default(0),
  fetchDescription: z.boolean().default(true),
  hoursOld: z.number().int().positive().optional(),
  radiusKm: z.number().int().positive().optional(),
  jobType: z.enum(['fulltime', 'parttime', 'contract', 'internship', 'temporary']).optional(),
  remote: z.boolean().optional(),
  easyApply: z.boolean().optional(),
});
export type JobSpyWorkerInput = z.infer<typeof workerInputSchema>;

const workerOutputSchema = z.object({
  version: z.literal(1),
  requestId: z.string(),
  jobs: z.array(z.object({
    sourceJobId: z.string(),
    title: z.string(),
    company: z.string(),
    location: z.string(),
    url: z.string(),
    directJobUrl: z.string().nullable().optional(),
    description: z.string(),
    descriptionStatus: z.enum(['complete', 'partial', 'missing', 'blocked', 'closed']),
    salary: z.object({
      min: z.number().optional(),
      max: z.number().optional(),
      currency: z.string(),
      period: z.enum(['hour', 'month', 'year']),
    }).nullable().optional(),
    postedAt: z.string().nullable().optional(),
    source: z.enum(JOBSPY_SOURCES),
    jobType: z.enum(['fulltime', 'parttime', 'contract', 'internship', 'temporary']).nullable().optional(),
    isRemote: z.boolean().nullable().optional(),
    workArrangement: z.enum(['remote', 'hybrid', 'onsite']).nullable().optional(),
    emails: z.array(z.string()).nullable().optional(),
  })),
  hasMore: z.boolean(),
  warnings: z.array(z.string()).optional(),
  error: z.string().nullable(),
  linkedinRetryAfterSeconds: z.number().int().positive().max(10_000_000_000).optional(),
  detail: z.object({
    description: z.string(),
    descriptionStatus: z.enum(['complete', 'partial', 'missing', 'blocked', 'closed']),
  }).optional(),
});
export type JobSpyWorkerOutput = z.infer<typeof workerOutputSchema>;

let linkedInRetryAt = 0;
let linkedInTurn = Promise.resolve();

// Searches and individual retries share the same worker slot and cooldown.
// Other boards can keep running while LinkedIn requests are paused.
async function withLinkedInWorker<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const previous = linkedInTurn;
  let release = () => {};
  const turn = new Promise<void>(resolve => { release = resolve; });
  linkedInTurn = previous.then(() => turn);

  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason); });
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([previous, cancelled]);
    signal.throwIfAborted();
    return await work();
  } finally {
    signal.removeEventListener('abort', abort);
    release();
  }
}

function rememberLinkedInCooldown(retryAfterSeconds?: number): Date | undefined {
  if (retryAfterSeconds !== undefined) {
    linkedInRetryAt = Math.max(linkedInRetryAt, Date.now() + retryAfterSeconds * 1000);
  }
  return linkedInRetryAt > Date.now() ? new Date(linkedInRetryAt) : undefined;
}

function linkedinCooldownMessage(retryAt: Date): string {
  const minutes = Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 60_000));
  return `LinkedIn is rate-limiting requests. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or open a saved posting and paste the description.`;
}

/** Each request owns its process so cancelling one search leaves other sessions running. */
export async function fetchJobsViaJobSpy(
  input: JobSpyWorkerInput,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<JobSpyWorkerOutput & { linkedinRetryAt?: Date }> {
  const params = workerInputSchema.parse(input);
  if (!params.sources.includes('linkedin')) {
    const result = await runWorker(params, signal, timeoutMs);
    if (result.error) throw new Error(result.error);
    return result;
  }
  return withLinkedInWorker(signal, async () => {
    const pause = rememberLinkedInCooldown();
    if (pause) throw new Error(linkedinCooldownMessage(pause));

    const result = await runWorker(params, signal, timeoutMs);
    const linkedinRetryAt = rememberLinkedInCooldown(result.linkedinRetryAfterSeconds);
    if (result.error) throw new Error(linkedinRetryAt ? linkedinCooldownMessage(linkedinRetryAt) : result.error);
    return linkedinRetryAt ? {
      ...result,
      linkedinRetryAt,
      warnings: [
        ...(result.jobs.length ? ['Partial results · LinkedIn rate limited'] : []),
        linkedinCooldownMessage(linkedinRetryAt),
        ...(result.warnings ?? []),
      ],
    } : result;
  });
}

type LinkedInDescription = NonNullable<JobSpyWorkerOutput['detail']> & { descriptionRetryAt?: Date };

export async function fetchLinkedInDescription(linkedinUrl: string, signal: AbortSignal): Promise<LinkedInDescription> {
  return withLinkedInWorker(signal, async () => {
    const pause = rememberLinkedInCooldown();
    if (pause) return { description: '', descriptionStatus: 'blocked' as const, descriptionRetryAt: pause };

    const response = await runWorker({ linkedinUrl }, signal, 15_000);
    const descriptionRetryAt = rememberLinkedInCooldown(response.linkedinRetryAfterSeconds);
    if (response.error) throw new Error(response.error);
    if (!response.detail) throw new Error('The worker returned no LinkedIn detail response.');
    return { ...response.detail, descriptionRetryAt };
  });
}

async function runWorker(params: JobSpyWorkerInput | { linkedinUrl: string }, signal: AbortSignal, timeoutMs: number): Promise<JobSpyWorkerOutput> {
  signal.throwIfAborted();
  const { python, script } = workerPaths();
  if (!python || !script || !isJobSpyConfigured()) {
    throw new Error('Install the local JobSpy worker first. See workers/jobspy/README.md.');
  }
  const requestId = randomUUID();

  return new Promise((resolve, reject) => {
    const child = spawn(python, [script], { windowsHide: true, stdio: 'pipe' });
    let output = '';
    let stderr = '';

    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }

    function fail(error: Error) {
      cleanup();
      child.kill();
      reject(error);
    }

    function onAbort() {
      fail(new DOMException('Search cancelled.', 'AbortError'));
    }

    const timer = setTimeout(() => fail(new Error('Job board search timed out. Try fewer results or turn off full descriptions.')), timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 15_000_000) fail(new Error('Job board response was too large.'));
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.once('error', fail);
    child.stdin.once('error', fail);
    child.once('close', (code) => {
      cleanup();
      if (signal.aborted) return;
      if (code !== 0) {
        const message = stderr.includes("No module named 'jobspy'")
          ? 'Install the JobSpy dependencies from workers/jobspy/requirements.txt.'
          : `Job board worker exited with code ${code}.`;
        reject(new Error(message));
        return;
      }
      try {
        const response = workerOutputSchema.parse(JSON.parse(output));
        if (response.requestId !== requestId) throw new Error('Unexpected JobSpy response.');
        resolve(response);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({ version: 1, requestId, params }) + '\n');
  });
}
