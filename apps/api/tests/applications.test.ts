import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose, { Types } from 'mongoose';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { connectDB, closeDB } from '../src/config/mongodb';
import { Application } from '../src/modules/applications/application.model';
import { GeneratedDocument } from '../src/modules/resumes/resume.model';
import { runDueGmailChecks } from '../src/modules/applications/gmail.service';
import * as jobspy from '../src/modules/scraping/jobspy-bridge';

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

  it('checks only labeled Gmail messages and requires confirmation before recording a match', async () => {
    const jobId = await createJob('https://example.invalid/jobs/gmail-check');
    const route = `/api/applications/jobs/${jobId}`;
    expect((await call(`${route}/draft`, 'PUT', {
      status: 'ready_for_review', resumeId: null, coverLetterId: null, notes: '', answers: '',
    })).status).toBe(200);

    const nativeFetch = globalThis.fetch;
    let includeUnclear = false;
    const getGoogle = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin === base) return nativeFetch(input, init);
      if (url.hostname === 'oauth2.googleapis.com') {
        const body = new URLSearchParams(String(init?.body));
        if (url.pathname === '/revoke') return new Response(null, { status: 200 });
        if (body.get('grant_type') === 'authorization_code') {
          expect(body.get('code_verifier')).toMatch(/^[\w-]{43}$/);
          return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' });
        }
        expect(body.get('refresh_token')).toBe('fixture-refresh');
        return Response.json({ access_token: 'fixture-access' });
      }
      expect(url.hostname).toBe('gmail.googleapis.com');
      switch (url.pathname) {
        case '/gmail/v1/users/me/labels': return Response.json({ labels: [{ id: 'Label_1', name: 'Job Applications' }] });
        case '/gmail/v1/users/me/profile': return Response.json({ emailAddress: 'fixture@example.invalid' });
        case '/gmail/v1/users/me/messages':
          expect(url.searchParams.get('labelIds')).toBe('Label_1');
          expect(url.searchParams.get('q')).toBe('newer_than:30d');
          return Response.json({ messages: [{ id: 'message1' }, ...(includeUnclear ? [{ id: 'message2' }] : [])] });
        case '/gmail/v1/users/me/messages/message1':
          return Response.json({
            threadId: 'thread1', internalDate: String(Date.now()), snippet: 'We would like to schedule an interview.',
            payload: { headers: [{ name: 'Subject', value: 'Example · Software Developer interview invitation' }] },
          });
        case '/gmail/v1/users/me/messages/message2':
          return Response.json({ threadId: 'thread2', internalDate: String(Date.now()), snippet: 'A general update.' });
        default: throw new Error('Unexpected fixture request');
      }
    });
    vi.stubEnv('GMAIL_CLIENT_ID', 'fixture-client');
    vi.stubEnv('GMAIL_CLIENT_SECRET', 'fixture-secret');
    vi.stubEnv('GMAIL_TOKEN_KEY', 'f'.repeat(64));
    vi.stubEnv('GMAIL_APPLICATION_LABEL', 'Job Applications');
    vi.stubEnv('GMAIL_OLLAMA_MODEL', '');
    vi.stubGlobal('fetch', getGoogle);
    const gmail = '/api/applications/gmail';
    try {
      const started = await call(`${gmail}/connect`, 'POST');
      expect(started.status).toBe(200);
      const google = new URL((await started.json()).url);
      expect(google.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly');
      expect(google.searchParams.get('code_challenge_method')).toBe('S256');
      const cookie = started.headers.get('set-cookie')!.split(';')[0];
      const callback = `${base}${gmail}/callback?state=${google.searchParams.get('state')}&code=fixture-code`;
      const wrongBrowser = await nativeFetch(callback, { redirect: 'manual' });
      expect(wrongBrowser.headers.get('location')).toContain('connection_failed');
      const completed = await nativeFetch(callback, { headers: { Cookie: cookie }, redirect: 'manual' });
      expect(completed.headers.get('location')).toContain('gmail=connected');
      expect((await (await call(gmail, 'GET', undefined, other)).json()).connected).toBe(false);
      expect(await (await call(gmail)).json()).toMatchObject({ autoCheck: false, replies: [] });
      const googleCalls = () => getGoogle.mock.calls.filter(([input]) => new URL(String(input)).origin !== base).length;
      const initialCalls = googleCalls();
      await runDueGmailChecks();
      expect(googleCalls()).toBe(initialCalls);
      const schedulePath = `${gmail}/schedule`;
      const enabled = await call(schedulePath, 'PUT', { enabled: true });
      expect(await enabled.json()).toMatchObject({ autoCheck: true, nextCheckAt: expect.any(String) });
      await runDueGmailChecks();
      expect(googleCalls()).toBe(initialCalls);
      const makeDue = () => mongoose.connection.collection('gmailconnections')
        .updateOne({ ownerId: new Types.ObjectId(ownerId) }, { $set: { nextCheckAt: new Date(0) } });
      await makeDue();
      await runDueGmailChecks();
      const queue = await (await call(gmail)).json();
      expect(queue).toMatchObject({ lastCheckedAt: expect.any(String), replies: [{ id: 'message1', jobId, outcome: 'interview' }] });
      expect(queue.replies[0]).not.toHaveProperty('subject');
      const checked = await call(`${gmail}/check`, 'POST');
      expect(checked.status).toBe(200);
      const { replies } = await checked.json();
      expect(replies).toMatchObject([{ id: 'message1', jobId, outcome: 'interview' }]);
      expect(replies[0]).not.toHaveProperty('snippet');
      expect((await (await call(route)).json()).application.status).toBe('ready_for_review');
      expect((await call(`${gmail}/replies/message1/confirm`, 'POST', { jobId }, other)).status).toBe(409);

      const recorded = await call(`${gmail}/replies/message1/confirm`, 'POST', { jobId });
      expect(recorded.status).toBe(200);
      const updated = await recorded.json();
      expect(updated.status).toBe('interview');
      expect(updated.timeline.at(-1).sourceUrl).toBe(replies[0].url);
      includeUnclear = true;
      await makeDue();
      await runDueGmailChecks();
      expect(await (await call(gmail)).json()).toMatchObject({ replies: [{ id: 'message2', outcome: 'unclear' }] });
      expect(await (await call(`${gmail}/replies/message2`, 'DELETE')).json()).toMatchObject({ replies: [] });
      await makeDue();
      await runDueGmailChecks();
      expect(await (await call(gmail)).json()).toMatchObject({ replies: [] });
      expect(await (await call(schedulePath, 'PUT', { enabled: false })).json()).toMatchObject({ autoCheck: false });
      expect(await (await call(gmail, 'DELETE')).json()).toMatchObject({ connected: false, revoked: true });
      expect((await call(`${gmail}/check`, 'POST')).status).toBe(409);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }, 15000);

  it('saves a review draft, pins approved document versions, and records Applied only after confirmation', async () => {
    const jobId = await createJob('https://example.invalid/jobs/review');
    const otherJob = await createJob('https://example.invalid/jobs/other');
    const route = `/api/applications/jobs/${jobId}`;
    const approved = await createDocument(jobId, 'approved');
    const unfinished = await createDocument(jobId, 'draft');
    const unrelated = await createDocument(otherJob, 'approved');
    const payload = { status: 'saved', resumeId: approved.id, coverLetterId: null, notes: 'Follow up next week.', answers: 'Availability: June.' };
    expect((await call(`${route}/draft`, 'PUT', payload, other)).status).toBe(404);
    for (const resumeId of [unfinished.id, unrelated.id]) {
      expect((await call(`${route}/draft`, 'PUT', { ...payload, resumeId })).status).toBe(400);
    }
    expect((await call(`${route}/draft`, 'PUT', { ...payload, coverLetterId: approved.id })).status).toBe(400);
    expect((await call(`${route}/draft`, 'PUT', payload)).status).toBe(200);
    for (const status of ['preparing', 'ready_for_review', 'ready_for_review']) {
      expect((await call(`${route}/draft`, 'PUT', { ...payload, status })).status).toBe(200);
    }
    const { application } = await (await call(route)).json();
    expect(application).toMatchObject({
      status: 'ready_for_review', resumeId: approved.id, notes: payload.notes, answers: payload.answers,
    });
    expect(application.timeline.map((event: { status: string }) => event.status)).toEqual(['saved', 'preparing', 'ready_for_review']);
    expect((await call(`${route}/submit`, 'POST', { resumeId: approved.id })).status).toBe(410);
    expect((await call(`${route}/assist/continue`, 'POST', {})).status).toBe(400);
    expect((await call(`${route}/assist`, 'POST', { fullName: 'Morgan Chen' })).status).toBe(409);
    expect((await call(`${route}/status`, 'PATCH', { status: 'applied' })).status).toBe(400);
    const confirmed = await call(`${route}/status`, 'PATCH', { status: 'applied', confirmedSubmission: true });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ status: 'applied', resumeId: approved.id });
    expect((await call(`${route}/draft`, 'PUT', payload)).status).toBe(409);
  });

  it('preserves application progress when the employer integrations are removed', async () => {
    const url = 'https://www.linkedin.com/jobs/view/12345';
    const jobId = await createJob(url);
    const route = `/api/applications/jobs/${jobId}`;
    const draft = await createDocument(jobId, 'draft');
    const approved = await createDocument(jobId, 'approved');
    await Application.create({
      ownerId, jobId, status: 'submitting', title: 'Software Developer', source: 'lever',
      timeline: [{ status: 'submitting', at: new Date(), message: 'Submission started.' }],
    });
    expect((await call(route, 'GET', undefined, other)).status).toBe(404);
    expect((await call(`${route}/submit`, 'POST', { resumeId: approved.id })).status).toBe(410);
    const workspace = await (await call(route)).json();
    expect(workspace.url).toBe(url);
    expect(workspace.application.status).toBe('unconfirmed');
    expect(workspace.documents.map((doc: { id: string }) => doc.id)).toEqual([approved.id]);
    expect(workspace.documents.some((doc: { id: string }) => doc.id === draft.id)).toBe(false);

    expect((await call(`${route}/status`, 'PATCH', { status: 'interview' })).status).toBe(200);
    const items = await (await call('/api/applications')).json();
    expect(items.find((item: { jobId: string }) => item.jobId === jobId)?.status).toBe('interview');
  });

  it('lets applicants track external board outcomes while holding unsupported submissions', async () => {
    const jobId = await createJob('https://www.linkedin.com/jobs/view/12345');
    const route = `/api/applications/jobs/${jobId}`;
    const approved = await createDocument(jobId, 'approved');
    expect((await call(`${route}/submit`, 'POST', { resumeId: approved.id })).status).toBe(410);
    const descriptionPath = `/api/jobs/${jobId}/description`;
    expect((await call(descriptionPath, 'PATCH', { description: 'Unauthorized change' }, other)).status).toBe(404);
    const job = await call(descriptionPath, 'PATCH', { description: 'Develop and maintain reporting dashboards.' });
    expect((await job.json()).descriptionStatus).toBe('complete');
    const tracked = await call(`${route}/status`, 'PATCH', { status: 'rejected' });
    expect(tracked.status).toBe(200);
    expect((await tracked.json()).status).toBe('rejected');
  });

  it('retries an incomplete LinkedIn description without replacing a complete one', async () => {
    const listing = 'https://ca.linkedin.com/jobs/view/engineer-12346';
    const jobId = await createJob(listing);
    const path = `/api/jobs/${jobId}/description/refresh`;
    const detail = vi.spyOn(jobspy, 'fetchLinkedInDescription')
      .mockResolvedValueOnce({ description: '', descriptionStatus: 'blocked' })
      .mockResolvedValueOnce({ description: 'Maintain Node.js services.', descriptionStatus: 'complete' });
    try {
      expect((await call(path, 'POST', undefined, other)).status).toBe(404);
      expect(detail).not.toHaveBeenCalled();
      expect(await (await call(path, 'POST')).json()).toMatchObject({ descriptionStatus: 'blocked' });
      expect(await (await call(path, 'POST')).json()).toMatchObject({
        descriptionStatus: 'complete', description: 'Maintain Node.js services.', derivedSkills: ['node.js'],
      });
      expect(await (await call(path, 'POST')).json()).toMatchObject({ descriptionStatus: 'complete' });
      expect(detail).toHaveBeenCalledTimes(2);
      expect(detail).toHaveBeenCalledWith(listing, expect.any(AbortSignal));
    } finally {
      detail.mockRestore();
    }
  });

  it('records a LinkedIn cooldown and lets a pasted description resolve it immediately', async () => {
    const jobId = await createJob('https://www.linkedin.com/jobs/view/12347');
    const path = `/api/jobs/${jobId}/description`;
    const retryAt = new Date(Date.now() + 5 * 60_000);
    const detail = vi.spyOn(jobspy, 'fetchLinkedInDescription').mockResolvedValue({
      description: '', descriptionStatus: 'blocked', descriptionRetryAt: retryAt,
    });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await call(`${path}/refresh`, 'POST');
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ descriptionStatus: 'blocked', descriptionRetryAt: retryAt.toISOString() });
      }
      expect(detail).toHaveBeenCalledTimes(1);
      const saved = await (await call(path, 'PATCH', { description: 'Maintain reporting pipelines.' })).json();
      expect(saved).toMatchObject({ descriptionStatus: 'complete', description: 'Maintain reporting pipelines.' });
      expect(saved).not.toHaveProperty('descriptionRetryAt');
    } finally {
      detail.mockRestore();
    }
  });
});
