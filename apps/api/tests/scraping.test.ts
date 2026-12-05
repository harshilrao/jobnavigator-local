import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { connectDB, closeDB } from '../src/config/mongodb';
import {
  createAdapter,
  listAdapters,
  isSourceSupported,
  type ScrapeSourceAdapter,
} from '../src/modules/scraping/adapters';
import {
  getScrapeSession,
  cancelScrapeSession,
  runScrapeSession,
  getScrapeEvents,
} from '../src/modules/scraping/scrape.service';
import { Job } from '../src/modules/jobs/job.model';
import { ScrapeSession } from '../src/modules/scraping/scrape.model';

const MONGODB_URI = process.env.MONGODB_URI;
const dbDescribe = MONGODB_URI ? describe : describe.skip;

let accessToken = '';
let ownerId = '';

async function registerAndLogin(baseURL: string): Promise<{ token: string; userId: string }> {
  const email = `test-${Date.now()}-${Math.random().toString(36).slice(2)}@example.invalid`;
  await fetch(`${baseURL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Str0ng!Pass123' }),
  });
  const res = await fetch(`${baseURL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Str0ng!Pass123' }),
  });
  const body = await res.json();
  return { token: body.accessToken as string, userId: (body as { user?: { id?: string } }).user?.id as string };
}

async function request(
  baseURL: string,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseURL}${path}`, init);
  let parsed: unknown;
  try { parsed = await res.json(); } catch { parsed = undefined; }
  return { status: res.status, body: parsed };
}

describe('Scraping adapters', () => {
  it('exposes only the five public job boards', () => {
    const sources = ['linkedin', 'indeed', 'glassdoor', 'zip_recruiter', 'google'];
    expect(listAdapters().map(adapter => adapter.sourceId)).toEqual(sources);
    for (const source of sources) expect(createAdapter(source)?.sourceId).toBe(source);
    for (const source of ['greenhouse', 'lever', 'ashby', 'smartrecruiters']) {
      expect(isSourceSupported(source)).toBe(false);
      expect(createAdapter(source)).toBeUndefined();
    }
  });
});

function fixtureAdapter(source: string): ScrapeSourceAdapter | undefined {
  const base = createAdapter(source);
  if (!base) return undefined;
  return {
    ...base,
    async fetchJobs({ offset = 0, limit = 10, signal }) {
      await new Promise(resolve => setTimeout(resolve, 80));
      signal.throwIfAborted();
      const jobs = [1, 2].map(id => ({
        sourceJobId: String(id), title: 'Software engineer', company: 'Example',
        description: 'Build dashboards with TypeScript.', descriptionStatus: 'complete' as const,
        location: 'Toronto, Ontario, Canada', url: `https://www.linkedin.com/jobs/view/1234${id}/`,
        directJobUrl: `https://example.invalid/jobs/${id}/apply`,
      }));
      return { jobs: jobs.slice(offset, offset + limit), hasMore: offset + limit < jobs.length };
    },
  };
}

dbDescribe('Phase 4: Scrape sessions (requires MONGODB_URI)', () => {
  let server: import('http').Server;
  let baseURL: string;

  beforeAll(async () => {
    await connectDB();
    const { createApp } = await import('../src/app');
    const app = createApp();
    server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === 'string' ? parseInt(addr.split(':').pop() ?? '0', 10) : (addr as { port: number }).port;
    baseURL = `http://127.0.0.1:${port}`;
    const { token, userId } = await registerAndLogin(baseURL);
    accessToken = token;
    ownerId = userId;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDB();
  });

  beforeEach(async () => {
    // Clean jobs and sessions between tests (owner-scoped to avoid clobbering
    // other test files that share the same database).
    await Job.deleteMany({ ownerId }).exec();
    await ScrapeSession.deleteMany({ ownerId }).exec();
  });

  it('creates a scrape session', async () => {
    const { status, body } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      {
        filter: { q: 'engineer', sources: ['linkedin', 'indeed'] },
        sources: ['linkedin', 'indeed'],
        locations: ['Toronto'],
      },
      accessToken,
    );
    expect(status).toBe(201);
    const b = body as { id?: string; status?: string; sources?: string[] };
    expect(typeof b.id).toBe('string');
    expect(b.status).toBe('queued');
    expect(Array.isArray(b.sources)).toBe(true);
    expect(b.sources).toHaveLength(2);
  });

  it('rejects session with no sources', async () => {
    const { status } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      { filter: {}, sources: [] },
      accessToken,
    );
    expect(status).toBe(400);
  });

  it('rejects session without authentication', async () => {
    const { status } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      { filter: {}, sources: ['linkedin'] },
    );
    expect(status).toBe(401);
  });

  it('runs a scrape session against a fixture adapter and saves jobs', async () => {
    const { body: createBody } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      {
        filter: { q: 'engineer', sources: ['linkedin'] },
        sources: ['linkedin'],
        locations: ['Toronto'],
      },
      accessToken,
    );
    const sessionId = (createBody as { id?: string }).id as string;

    await runScrapeSession(sessionId, ownerId, fixtureAdapter);

    // Verify jobs were saved
    const jobs = await Job.find({ ownerId }).exec();
    expect(jobs.length).toBeGreaterThan(0);

    // Verify session status
    const session = await getScrapeSession(ownerId, sessionId);
    expect(session?.status).toBe('completed');
    expect(session?.totalSaved).toBeGreaterThan(0);

    // Verify events were persisted
    const events = await getScrapeEvents(sessionId, ownerId);
    expect(events.length).toBeGreaterThan(0);
    const types = events.map((e) => e.type);
    expect(types).toContain('started');
    expect(types).toContain('source_started');
    expect(types).toContain('job_saved');
  });

  it('keeps listing and direct application URLs from a job board', async () => {
    const { body } = await request(baseURL, 'POST', '/api/scrape/sessions', {
      filter: { limit: 1 }, sources: ['indeed'],
    }, accessToken);
    const { id } = body as { id: string };
    await runScrapeSession(id, ownerId, fixtureAdapter);

    const job = await Job.findOne({ ownerId });
    expect(job?.provenance.originalUrl).toBe('https://www.linkedin.com/jobs/view/12341/');
    expect(job?.provenance.canonicalUrl).toBe('https://example.invalid/jobs/1/apply');
    expect((await getScrapeSession(ownerId, id))?.status).toBe('paused');

    await runScrapeSession(id, ownerId, fixtureAdapter);
    expect(await Job.countDocuments({ ownerId })).toBe(2);
    expect((await getScrapeSession(ownerId, id))?.status).toBe('completed');
  });

  it('handles cancellation mid-run', async () => {
    const { body: createBody } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      {
        filter: { q: 'engineer', sources: ['linkedin'] },
        sources: ['linkedin'],
      },
      accessToken,
    );
    const sessionId = (createBody as { id?: string }).id as string;

    // Start run, wait until it's actually running, then cancel.
    const runPromise = runScrapeSession(sessionId, ownerId, fixtureAdapter);

    // Poll until the session has started running.
    for (let i = 0; i < 50; i++) {
      const s = await getScrapeSession(ownerId, sessionId);
      if (s?.status === 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    await cancelScrapeSession(ownerId, sessionId);

    await runPromise;

    const session = await getScrapeSession(ownerId, sessionId);
    expect(['cancelled', 'completed']).toContain(session?.status);
    if (session?.status === 'cancelled') {
      expect(session?.cancelRequested).toBe(true);
    }
  });

  it('dedups jobs by source + sourceJobId on re-run', async () => {
    const { body: createBody } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      {
        filter: { sources: ['linkedin'] },
        sources: ['linkedin'],
      },
      accessToken,
    );
    const sessionId = (createBody as { id?: string }).id as string;

    await runScrapeSession(sessionId, ownerId, fixtureAdapter);

    const firstRunJobs = await Job.countDocuments({ ownerId }).exec();
    expect(firstRunJobs).toBeGreaterThan(0);

    // Create a new session and run again — same source+sourceJobId should dedup
    const { body: createBody2 } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      {
        filter: { sources: ['linkedin'] },
        sources: ['linkedin'],
      },
      accessToken,
    );
    const sessionId2 = (createBody2 as { id?: string }).id as string;

    await runScrapeSession(sessionId2, ownerId, fixtureAdapter);

    const secondRunJobs = await Job.countDocuments({ ownerId }).exec();
    expect(secondRunJobs).toBe(firstRunJobs); // No new jobs added
  });

  it('lists scrape sessions for owner', async () => {
    // Create two sessions
    await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      { filter: {}, sources: ['linkedin'] },
      accessToken,
    );
    await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      { filter: {}, sources: ['indeed'] },
      accessToken,
    );

    const { status, body } = await request(
      baseURL,
      'GET',
      '/api/scrape/sessions',
      undefined,
      accessToken,
    );
    expect(status).toBe(200);
    const b = body as { sessions?: unknown[] };
    expect(Array.isArray(b.sessions)).toBe(true);
    expect(b.sessions?.length).toBeGreaterThanOrEqual(2);
  });

  it('gets SSE events for a session', async () => {
    const { body: createBody } = await request(
      baseURL,
      'POST',
      '/api/scrape/sessions',
      { filter: {}, sources: ['linkedin'] },
      accessToken,
    );
    const sessionId = (createBody as { id?: string }).id as string;

    await runScrapeSession(sessionId, ownerId, fixtureAdapter);

    // Fetch persisted events directly from the service (SSE reconnect path).
    const events = await getScrapeEvents(sessionId, ownerId);
    expect(events.length).toBeGreaterThan(0);
    const types = events.map((e) => e.type);
    expect(types).toContain('started');
    expect(types).toContain('source_started');
    expect(types).toContain('job_saved');
  });
});