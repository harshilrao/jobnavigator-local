import { EventEmitter } from 'events';
import mongoose from 'mongoose';

/** Job types that can be run in background */
export type JobType = 'tailor_resume' | 'generate_cover_letter' | 'score_resume';

/** Status of a background job */
export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/** Metadata for a background job */
export interface JobMeta {
  runId: string;
  jobType: JobType;
  scopeKey: string;
  ownerId: string;
  targetJobId?: string;
  meta?: Record<string, unknown>;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  status: JobStatus;
  error?: string;
  result?: unknown;
}

/** In-flight job info for monitoring */
export interface InFlightJob {
  runId: string;
  jobType: JobType;
  scopeKey: string;
  ownerId: string;
  targetJobId?: string;
  startedAt: Date;
  meta?: Record<string, unknown>;
  status: JobStatus;
  completedAt?: Date;
  error?: string;
  result?: unknown;
}

/** Semaphore configuration */
const SEMAPHORE_LIMITS: Record<JobType, number> = {
  tailor_resume: 2,
  generate_cover_letter: 2,
  score_resume: 3,
};

/** Active semaphores by job type */
const semaphores: Map<JobType, { current: number; waiting: Array<() => void> }> = new Map();

/** In-flight jobs tracker (includes completed jobs for result retrieval) */
const inFlightJobs = new Map<string, InFlightJob>();

/** Event emitter for job updates */
export const jobEvents = new EventEmitter();

/** Initialize semaphores */
function initSemaphores(): void {
  for (const jobType of Object.keys(SEMAPHORE_LIMITS) as JobType[]) {
    semaphores.set(jobType, { current: 0, waiting: [] });
  }
}

/** Get semaphore limit for a job type */
function getSemaphoreLimit(jobType: JobType): number {
  // Check settings for override - for now use hardcoded defaults
  return SEMAPHORE_LIMITS[jobType] ?? 1;
}

/** Acquire semaphore for a job type */
async function acquireSemaphore(jobType: JobType): Promise<void> {
  const sem = semaphores.get(jobType)!;
  const limit = getSemaphoreLimit(jobType);

  if (sem.current < limit) {
    sem.current++;
    return;
  }

  // Wait for release
  return new Promise((resolve) => {
    sem.waiting.push(resolve);
  });
}

/** Release semaphore for a job type */
function releaseSemaphore(jobType: JobType): void {
  const sem = semaphores.get(jobType)!;
  if (sem.waiting.length > 0) {
    const next = sem.waiting.shift()!;
    next();
  } else {
    sem.current = Math.max(0, sem.current - 1);
  }
}

/** Generate a unique run ID */
function generateRunId(): string {
  return `run_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Launch a background job with deduplication and semaphore gating.
 * Returns the runId immediately (202 pattern).
 */
export async function launchBackgroundJob<
  TArgs extends Record<string, unknown>,
  TResult
>(params: {
  jobType: JobType;
  scopeKey: string;
  ownerId: string | mongoose.Types.ObjectId;
  targetJobId?: string;
  meta?: Record<string, unknown>;
  func: (args: TArgs) => Promise<TResult>;
  funcArgs: TArgs;
}): Promise<{ runId: string; deduplicated: boolean }> {
  const ownerIdStr = params.ownerId instanceof mongoose.Types.ObjectId
    ? params.ownerId.toString()
    : params.ownerId;

  const fullScopeKey = `${params.jobType}:${params.scopeKey}`;

  cleanupOldJobs();

  // Check for an active job with the same scope key.
  for (const [, job] of inFlightJobs) {
    if (job.scopeKey === fullScopeKey && job.ownerId === ownerIdStr
      && (job.status === 'pending' || job.status === 'running')) {
      // Job already in-flight for this scope - return existing runId
      return { runId: job.runId, deduplicated: true };
    }
  }

  const runId = generateRunId();

  // Register as in-flight
  const inFlight: InFlightJob = {
    runId,
    jobType: params.jobType,
    scopeKey: fullScopeKey,
    ownerId: ownerIdStr,
    targetJobId: params.targetJobId,
    startedAt: new Date(),
    meta: params.meta,
    status: 'pending',
  };
  inFlightJobs.set(runId, inFlight);

  // Emit event for monitoring
  jobEvents.emit('started', inFlight);

  // Run in background (fire and forget)
  runJobBackground(runId, params.jobType, fullScopeKey, ownerIdStr, params.targetJobId, params.meta, params.func, params.funcArgs);

  return { runId, deduplicated: false };
}

/** Actually run the job in background */
async function runJobBackground<TArgs extends Record<string, unknown>, TResult>(
  runId: string,
  jobType: JobType,
  scopeKey: string,
  ownerId: string,
  targetJobId: string | undefined,
  meta: Record<string, unknown> | undefined,
  func: (args: TArgs) => Promise<TResult>,
  funcArgs: TArgs
): Promise<void> {
  try {
    // Acquire semaphore
    await acquireSemaphore(jobType);

    // Update status to running
    const job = inFlightJobs.get(runId);
    if (job) {
      job.status = 'running';
      jobEvents.emit('running', { runId, jobType, scopeKey, ownerId });
    }

    // Execute the job function
    const result = await func(funcArgs);

    // Store result and mark completed
    const completedJob = inFlightJobs.get(runId);
    if (completedJob) {
      completedJob.status = 'completed';
      completedJob.completedAt = new Date();
      completedJob.result = result;
    }
    jobEvents.emit('completed', { runId, jobType, scopeKey, ownerId, result });

  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const failedJob = inFlightJobs.get(runId);
    if (failedJob) {
      failedJob.status = 'failed';
      failedJob.completedAt = new Date();
      failedJob.error = err.message;
    }
    jobEvents.emit('failed', { runId, jobType, scopeKey, ownerId, error: err.message });
  } finally {
    // Release semaphore but keep job in map for result retrieval
    // Job will be cleaned up after result is fetched or after TTL
    releaseSemaphore(jobType);
    jobEvents.emit('finished', { runId, jobType, scopeKey, ownerId });
  }
}

/** Get all active in-flight jobs */
export function getActiveJobs(): InFlightJob[] {
  return Array.from(inFlightJobs.values());
}

/** Get in-flight jobs for a specific owner */
export function getActiveJobsForOwner(ownerId: string): InFlightJob[] {
  return Array.from(inFlightJobs.values()).filter(j => j.ownerId === ownerId);
}

/** Check if a scope key is currently in-flight for an owner */
export function isScopeInFlight(jobType: JobType, scopeKey: string, ownerId: string): boolean {
  const fullScopeKey = `${jobType}:${scopeKey}`;
  for (const job of inFlightJobs.values()) {
    if (job.scopeKey === fullScopeKey && job.ownerId === ownerId
      && (job.status === 'pending' || job.status === 'running')) {
      return true;
    }
  }
  return false;
}

/** Get semaphore status for monitoring */
export function getSemaphoreStatus(): Record<JobType, { current: number; limit: number; waiting: number }> {
  const status: Record<JobType, { current: number; limit: number; waiting: number }> = {} as any;
  for (const jobType of Object.keys(SEMAPHORE_LIMITS) as JobType[]) {
    const sem = semaphores.get(jobType)!;
    status[jobType] = {
      current: sem.current,
      limit: getSemaphoreLimit(jobType),
      waiting: sem.waiting.length,
    };
  }
  return status;
}

/** Get job by runId (includes completed/failed jobs for result retrieval) */
export function getJobByRunId(runId: string): InFlightJob | undefined {
  return inFlightJobs.get(runId);
}

/** Get and remove job result by runId (consumes the result) */
export function consumeJobResult(runId: string): InFlightJob | undefined {
  const job = inFlightJobs.get(runId);
  if (job && (job.status === 'completed' || job.status === 'failed')) {
    inFlightJobs.delete(runId);
    return job;
  }
  return job; // Return without deleting if still running
}

/** Clean up old completed/failed jobs (older than maxAgeMs) */
export function cleanupOldJobs(maxAgeMs: number = 24 * 60 * 60 * 1000): number {
  const now = Date.now();
  let cleaned = 0;
  for (const [runId, job] of inFlightJobs.entries()) {
    if ((job.status === 'completed' || job.status === 'failed') && job.completedAt) {
      if (now - job.completedAt.getTime() > maxAgeMs) {
        inFlightJobs.delete(runId);
        cleaned++;
      }
    }
  }
  return cleaned;
}

// Initialize on module load
initSemaphores();

/** Clear all in-flight jobs (for testing) */
export function clearAllJobs(): void {
  inFlightJobs.clear();
  initSemaphores();
}