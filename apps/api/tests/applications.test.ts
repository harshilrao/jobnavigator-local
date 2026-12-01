import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { Types } from 'mongoose';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { connectDB, closeDB } from '../src/config/mongodb';
import { Application } from '../src/modules/applications/application.model';
import { applicationTarget } from '../src/modules/applications/applicationTargets';
import { fillHostedApplication, normalizedLabel } from '../src/modules/applications/hostedApplication';
import { processNextApplication } from '../src/modules/applications/application.service';
import { GeneratedDocument } from '../src/modules/resumes/resume.model';
import { shutdownBrowserPool } from '../src/modules/resumes/pdfExport';

const lever = 'https://jobs.lever.co/example/fbf79f67-8ace-468d-abc8-17609dcd2919';
const greenhouse = 'https://job-boards.greenhouse.io/example/jobs/12345';

it('recognizes only dedicated employer form URLs and deduplicates aliases', () => {
  expect(applicationTarget(lever)?.url).toBe(`${lever}/apply`);
  expect(applicationTarget(greenhouse)?.key).toBe(applicationTarget('https://boards.greenhouse.io/example/jobs/12345?x=1')?.key);
  expect(applicationTarget('https://jobs.lever.co.example.invalid/example/fbf79f67-8ace-468d-abc8-17609dcd2919')).toBeUndefined();
  expect(applicationTarget('https://user@job-boards.greenhouse.io/example/jobs/12345')).toBeUndefined();
  expect(applicationTarget('https://www.linkedin.com/jobs/view/12345')).toBeUndefined();
});

const executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath();

describe.runIf(existsSync(executable))('Hosted application form', () => {
  let browser: Browser;
  const makeForm = (extra: string) => `<!doctype html>
    <form method="POST" enctype="multipart/form-data">
      <label>First Name<input name="firstName" required></label>
      <label>Last Name<input name="lastName" required></label>
      <label>Email<input name="email" required type="email"></label>
      <label>Résumé<input name="resume" type="file" required></label>
      <label>Cover letter<input name="coverLetter" type="file" required></label>
      ${extra}
      <button type="submit">Submit application</button>
    </form>`;

  beforeAll(async () => { browser = await chromium.launch({ executablePath: executable }); });
  afterAll(async () => { await browser?.close(); });

  it.each([lever, greenhouse])('sends the authorized PDF attachments and waits for confirmation at %s', async url => {
    const page = await browser.newPage();
    try {
      const target = applicationTarget(url)!;
      const authorize = vi.fn(async () => true);
      const makeLetter = vi.fn(async () => Buffer.from('approved-cover-letter'));
      let submission = '';
      await page.route('**/*', async route => {
        if (route.request().method() === 'POST') {
          submission = route.request().postData() ?? '';
          expect(authorize).toHaveBeenCalledTimes(1);
          await route.fulfill({ contentType: 'text/html', body: '<h1>Application submitted</h1>' });
        } else await route.fulfill({
          contentType: 'text/html',
          body: makeForm('<label>Work authorization<select name="authorization" required><option value="">Select</option><option value="yes">Yes</option></select></label>'),
        });
      });
      const result = await fillHostedApplication(page, {
        target,
        profile: { firstName: 'Morgan', lastName: 'Chen', email: 'morgan@example.invalid' },
        answers: new Map([[normalizedLabel('Work authorization'), 'Yes']]),
        resume: Buffer.from('approved-resume'),
        prepareCoverLetter: makeLetter,
      }, authorize);
      expect(result).toEqual({ status: 'applied', message: 'The employer form confirmed receipt of the application.' });
      expect(makeLetter).toHaveBeenCalledTimes(1);
      expect(submission).toContain('morgan@example.invalid');
      expect(submission).toContain('resume.pdf');
      expect(submission).toContain('cover-letter.pdf');
      expect(submission).toContain('name="authorization"');
    } finally {
      await page.close();
    }
  }, 15_000);

  it('does not submit or generate a letter when a required answer is missing', async () => {
    const page = await browser.newPage();
    try {
      const authorize = vi.fn(async () => true);
      const makeLetter = vi.fn(async () => Buffer.from('cover'));
      await page.route('**/*', route => route.fulfill({
        contentType: 'text/html',
        body: makeForm('<label>Notice period<input name="notice" required></label>'),
      }));
      const result = await fillHostedApplication(page, {
        target: applicationTarget(lever)!,
        profile: { firstName: 'Morgan', lastName: 'Chen', email: 'morgan@example.invalid' },
        answers: new Map(),
        resume: Buffer.from('resume'),
        prepareCoverLetter: makeLetter,
      }, authorize);
      expect(result).toEqual(expect.objectContaining({ status: 'action_required', message: expect.stringContaining('Notice period') }));
      expect(authorize).not.toHaveBeenCalled();
      expect(makeLetter).not.toHaveBeenCalled();
    } finally {
      await page.close();
    }
  });
});

describe.runIf(Boolean(process.env.MONGODB_URI))('Application tracker API', () => {
  const ownerId = new Types.ObjectId().toString();
  const token = signAccessToken({ sub: ownerId, email: 'owner@example.invalid' });
  const other = signAccessToken({ sub: new Types.ObjectId().toString(), email: 'another@example.invalid' });
  let server: Server;
  let base: string;

  beforeAll(async () => {
    await connectDB();
    server = createServer(createApp());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await shutdownBrowserPool();
    await closeDB();
  });

  const call = (path: string, method = 'GET', body?: unknown, bearer = token) => fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

  async function createJob(url: string) {
    const created = await call('/api/jobs', 'POST', { title: 'Software Developer', company: 'Example', canonicalUrl: url });
    expect(created.status).toBe(201);
    return (await created.json()).job.id as string;
  }

  async function createDocument(jobId: string, status: 'draft' | 'approved') {
    return GeneratedDocument.create({
      ownerId, jobId, originalResumeId: new Types.ObjectId(), type: 'resume', status,
      canonicalContent: { basics: { name: 'Morgan Chen', email: 'morgan@example.invalid' } },
    });
  }

  it.runIf(existsSync(executable))('queues once per posting, checks ownership and tracks confirmed receipt and outcomes', async () => {
    const jobId = await createJob(lever);
    const route = `/api/applications/jobs/${jobId}`;
    const draft = await createDocument(jobId, 'draft');
    const approved = await createDocument(jobId, 'approved');
    expect((await call(route, 'GET', undefined, other)).status).toBe(404);
    expect((await call(`${route}/submit`, 'POST', { resumeId: draft.id })).status).toBe(400);

    const responses = await Promise.all(Array.from({ length: 3 }, () =>
      call(`${route}/submit`, 'POST', { resumeId: approved.id }),
    ));
    expect(responses.every(response => response.status === 202)).toBe(true);
    expect(await Application.countDocuments({ ownerId, jobId })).toBe(1);

    const duplicate = await createJob(`${lever}/apply?ref=second-listing`);
    const otherResume = await createDocument(duplicate, 'approved');
    expect((await call(`/api/applications/jobs/${duplicate}/submit`, 'POST', { resumeId: otherResume.id })).status).toBe(409);

    const adapter = vi.fn<typeof import('../src/modules/applications/hostedApplication').submitHostedApplication>(async (input, begin) => {
      expect(input.profile.email).toBe('morgan@example.invalid');
      expect(input.resume.subarray(0, 4).toString()).toBe('%PDF');
      expect(await begin()).toBe(true);
      expect((await Application.findOne({ ownerId, jobId }))?.status).toBe('submitting');
      return { status: 'applied', message: 'The test employer confirmed receipt.' };
    });
    expect(await processNextApplication(adapter)).toBe(true);
    expect(adapter).toHaveBeenCalledTimes(1);
    const confirmed = await (await call(route)).json();
    expect(confirmed.application.status).toBe('applied');
    expect(confirmed.application.timeline.map((event: { status: string }) => event.status)).toEqual(['queued', 'preparing', 'submitting', 'applied']);
    expect((await call(`${route}/status`, 'PATCH', { status: 'interview' })).status).toBe(200);
    expect((await (await call('/api/applications')).json()).find((item: { jobId: string }) => item.jobId === jobId)?.status).toBe('interview');
  }, 20_000);

  it('lets applicants track external board outcomes while holding unsupported submissions', async () => {
    const jobId = await createJob('https://www.linkedin.com/jobs/view/12345');
    const route = `/api/applications/jobs/${jobId}`;
    const approved = await createDocument(jobId, 'approved');
    expect((await call(`${route}/submit`, 'POST', { resumeId: approved.id })).status).toBe(409);
    const descriptionPath = `/api/jobs/${jobId}/description`;
    expect((await call(descriptionPath, 'PATCH', { description: 'Unauthorized change' }, other)).status).toBe(404);
    const job = await call(descriptionPath, 'PATCH', { description: 'Develop and maintain reporting dashboards.' });
    expect((await job.json()).descriptionStatus).toBe('complete');
    const tracked = await call(`${route}/status`, 'PATCH', { status: 'rejected' });
    expect(tracked.status).toBe(200);
    expect((await tracked.json()).status).toBe('rejected');
  });
});
