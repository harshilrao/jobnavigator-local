import { once } from 'node:events';
import { createServer } from 'node:http';
import { Types } from 'mongoose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CanonicalResumeSchema, planOptions } from '@jobnavigator/shared';
import { getEnv } from '../src/config/env';
import * as store from '../src/modules/ai/chatgpt/store';
import * as fcc from '../src/modules/ai/fccClient';
import { ApplicationRun } from '../src/modules/applications/run.model';
import { processApplicationStep } from '../src/modules/applications/run.worker';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { closeDB, connectDB } from '../src/config/mongodb';
import { User } from '../src/modules/auth/user.model';
import { Persona } from '../src/modules/persona/persona.model';
import { Connection } from '../src/modules/integrations/access';
import { capture } from '../src/modules/integrations/posting';
import { estimatedUsd, metered, readUsage, UsageEvent, withUsage } from '../src/modules/ai/usage';
import { Job } from '../src/modules/jobs/job.model';

it('distinguishes billed, cached, unpriced, local and subscription usage', () => {
  const stats = readUsage({ input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 60 } });
  expect(stats).toMatchObject({ input: 100, output: 50, cached: 60 });
  expect(estimatedUsd('api', 'example', stats, { 'api/example': { input: 2, output: 4, cached: 1 } })).toBeCloseTo(340 / 1e6, 8);
  expect(estimatedUsd('fcc', 'unknown', stats)).toBeNull();
  expect(estimatedUsd('chatgpt', 'test', { reported: 1 })).toBeNull();
  expect(estimatedUsd('ollama', 'local', {})).toBe(0);
  expect(estimatedUsd('ollama', 'example:cloud', {})).toBeNull();
  expect(estimatedUsd('openrouter', 'name', readUsage({ cost: 0.025 }))).toBe(0.025);
  expect(readUsage({ inputTokens: 40, cacheReadTokens: 30, cacheWriteTokens: 20 }).input).toBe(90);
});

it('requires a confirmed, usable public posting rather than a credential-bearing URL', () => {
  const base = { title: 'Developer', description: 'Build', confirmed: true };
  for (const url of ['other', 'http://example.org/role', 'https://a:b@example.org/role', 'https://example.org/jobs']) {
    expect(capture.safeParse({ ...base, url }).success).toBe(false);
  }
});

const isolated = /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(process.env.MONGODB_URI ?? '') &&
  process.env.MONGODB_DB_NAME?.startsWith('jobnavigator_test_');
describe.runIf(!!isolated)('Local connections with a disposable database', () => {
  const owner = new Types.ObjectId();
  const other = new Types.ObjectId();
  const server = createServer(createApp());
  let origin: string;
  const session = (id = owner) => signAccessToken({ sub: String(id), email: 'test@example.invalid' });
  const send = (path: string, token: string, body?: object, method?: string, headers?: Record<string, string>) =>
    fetch(origin + '/api/' + path, { method: method || (body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      body: body && JSON.stringify(body) });
  async function issue(kind: string, allowActions = false, account = owner) {
    const response = await send('connections', session(account), { kind, allowActions });
    expect(response.status).toBe(201);
    return (await response.json()).token as string;
  }
  async function clientFor(token: string) {
    const client = new Client({ name: 'jobnavigator-tests', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(origin + '/api/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    });
    await client.connect(transport);
    return client;
  }
  const initialDatabase = getEnv().MONGODB_DB_NAME;
  beforeAll(async () => {
    // This suite's real worker must never claim another test suite's queued runs.
    getEnv().MONGODB_DB_NAME = 'jobnavigator_test_connections_' + String(owner);
    await connectDB();
    await Promise.all([Connection.init(), Job.init(), UsageEvent.init()]);
    await User.create([owner, other].map(_id => ({ _id, email: _id + '@example.invalid', passwordHash: 'fixture' })));
    await Persona.create({ ownerId: owner, fullName: 'Morgan Chen', phone: '555-0100',
      qaBank: [{ question: 'What do you build?', answer: 'Apps' }, { question: 'Expected salary', answer: 'private' }] });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Local server unavailable');
    origin = 'http://127.0.0.1:' + address.port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    for (const model of [Connection, UsageEvent, Job, Persona, ApplicationRun]) {
      await model.collection.deleteMany({ ownerId: { $in: [owner, other] } });
    }
    await User.deleteMany({ _id: { $in: [owner, other] } });
    await closeDB();
    getEnv().MONGODB_DB_NAME = initialDatabase;
  });

  it('scopes extension access, filters sensitive answers, deduplicates and revokes', async () => {
    const token = await issue('extension');
    const profile = await (await send('extension/profile', token)).json();
    expect(profile.contact.first).toBe('Morgan');
    expect(profile.answers).toEqual([{ question: 'What do you build?', answer: 'Apps' }]);
    expect((await send('extension/answer', token, { question: 'What do you build?', confirmed: true })).status).toBe(403);
    expect((await send('mcp', token, {})).status).toBe(401);
    expect((await send('extension/profile', session())).status).toBe(401);
    expect((await send('extension/profile', token, undefined, 'GET', { Origin: 'https://example.invalid' })).status).toBe(403);
    const posting = { url: 'https://example.org/post/42', description: 'Build software', title: 'Engineer', confirmed: true };
    const saved = await (await send('extension/jobs', token, posting)).json();
    expect(saved.duplicate).toBe(false);
    expect(await (await send('extension/jobs', token, posting)).json()).toMatchObject({ id: saved.id, duplicate: true });
    expect(await Job.countDocuments({ ownerId: other })).toBe(0);
    const next = await issue('extension', true);
    expect((await send('extension/profile', token)).status).toBe(401);
    expect((await send('extension/answer', next, { question: 'What is your salary?', confirmed: true })).status).toBe(400);
    await send('connections/extension', session(), undefined, 'DELETE');
    expect((await send('extension/profile', next)).status).toBe(401);
  });

  it('negotiates MCP and isolates search results and optional actions', async () => {
    const token = await issue('mcp', true);
    const first = await clientFor(token);
    const second = await clientFor(await issue('mcp', false, other));
    try {
      expect((await first.listTools()).tools.map(t => t.name)).toContain('prepare_application');
      expect((await second.listTools()).tools.every(t => t.annotations?.readOnlyHint)).toBe(true);
      const added = await first.callTool({ name: 'save_job', arguments: { url: 'https://example.org/post/78',
        description: 'Build systems', title: 'Designer', confirmed: true } });
      expect(added.isError).toBeFalsy();
      const { id } = JSON.parse((added.content as { text: string }[])[0].text);
      const own = await first.callTool({ name: 'get_job', arguments: { jobId: id } });
      expect(JSON.stringify(own.content)).toContain('Designer');
      const foreign = await second.callTool({ name: 'get_job', arguments: { jobId: id } });
      expect(foreign.isError).toBe(true);
      const list = await second.callTool({ name: 'list_jobs', arguments: {} });
      expect(JSON.stringify(list.content)).not.toContain('Designer');
      expect((await send('mcp', token, {}, 'POST', { Origin: 'https://other.invalid' })).status).toBe(403);
      await Connection.updateOne({ ownerId: owner, kind: 'mcp' }, { expiresAt: new Date(0) });
      expect((await send('mcp', token, {})).status).toBe(401);
    } finally { await first.close(); await second.close(); }
  });

  it('aggregates by owner, records failures without error text and excludes unpriced totals', async () => {
    await withUsage(String(owner), 'write', async () => {
      await metered('fcc', 'requested', undefined, true, async report => {
        report(readUsage({ prompt_tokens: 14, completion_tokens: 6, cost: 0.001 }, 'reported'));
      });
      await expect(metered('chatgpt', 'selected', 'verify', false, async () => { throw new Error('never log me'); }))
        .rejects.toThrow();
    });
    const result = await (await send('ai/usage?days=7', session())).json();
    expect(result.totals).toMatchObject({ calls: 2, input: 14, output: 6, fallbacks: 1, failures: 1, usd: 0.001, unpriced: 1 });
    expect(result.models.some((row: { model: string }) => row.model === 'reported')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('never log me');
    expect((await (await send('ai/usage', session(other))).json()).totals).toBeNull();
  });

  it('sends only career fields for an opted-in AI answer and records the model', async () => {
    const token = await issue('extension', true);
    await Persona.updateOne({ ownerId: owner }, { summary: 'I build SQL reporting tools.' });
    const local = 'ollama/qwen2.5:3b';
    const client = new fcc.FccClient({ ...getEnv(), FCC_PROXY_ENABLED: true, FCC_MODEL: local,
      FCC_FALLBACK_MODELS: '', FCC_BASE_URL: 'http://127.0.0.1:8082/v1' });
    const realFetch = globalThis.fetch;
    const modelInputs: string[] = [];
    try {
      vi.spyOn(store, 'accounts').mockResolvedValue({ profiles: [] });
      vi.spyOn(fcc, 'fccClient').mockReturnValue(client);
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (String(url).startsWith(origin + '/api/')) return realFetch(url, init);
        if (String(url).includes('/models?')) return Response.json({ data: [{ id: local }] });
        modelInputs.push(String(init?.body));
        return Response.json({ choices: [{ message: { content: '{"answer":"I build SQL reporting tools."}' } }] });
      });
      const answer = await send('extension/answer', token, { question: 'What do you build?', confirmed: true });
      expect(await answer.json()).toEqual({ answer: 'I build SQL reporting tools.', model: local });
      expect(modelInputs).toHaveLength(1);
      expect(modelInputs[0]).toContain('SQL reporting tools');
      expect(modelInputs[0]).not.toMatch(/555-0100|Morgan Chen|jn_extension_|private/);
      expect(await UsageEvent.countDocuments({ ownerId: owner, feature: 'answer', model: local })).toBe(1);
    } finally { vi.restoreAllMocks(); }
  });

  it('starts a draft over MCP and continues at the interrupted stage after a plan limit', async () => {
    const client = await clientFor(await issue('mcp', true));
    const resumeContent = CanonicalResumeSchema.parse({
      basics: { name: 'Morgan Chen', email: 'morgan@example.org', summary: 'I use SQL.' },
      skills: [{ name: 'SQL' }], projects: [{ name: 'Reports', description: 'Built SQL reports.' }],
    });
    await Persona.updateOne({ ownerId: owner }, { resumeContent });
    const profile: store.Profile = {
      id: 'account', client: 'test', options: planOptions.parse({ enabled: true, planFirst: '', compact: true, models: { write: '', verify: '', letter: '' } }),
      session: { access: 'fixture', identity: '', expires: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'] },
    };
    const data = { active: profile.id, profiles: [profile] };
    const local = 'ollama/qwen2.5:3b';
    const plan = [{ requirements: ['SQL'], keywords: ['SQL'] }, { edits: [], note: 'Initial draft' }];
    const backup = [{ edits: [], note: 'Checked draft' }, { body_paragraphs: ['I use SQL.'] }, { verdicts: ['keep'] }];
    try {
      vi.spyOn(store, 'accounts').mockImplementation(async () => structuredClone(data));
      vi.spyOn(store, 'update').mockImplementation(async (_owner, edit) => edit(data));
      vi.spyOn(fcc, 'fccClient').mockReturnValue(new fcc.FccClient({ ...getEnv(), FCC_PROXY_ENABLED: true,
        FCC_MODEL: local, FCC_FALLBACK_MODELS: '', FCC_BASE_URL: 'http://127.0.0.1:8082/v1' }));
      const post = await client.callTool({ name: 'save_job', arguments: { url: 'https://example.org/post/99',
        description: 'Required skills: SQL', title: 'Developer', confirmed: true } });
      const jobId = JSON.parse((post.content as { text: string }[])[0].text).id;
      const start = await client.callTool({ name: 'prepare_application', arguments: { jobId, resumeId: 'persona', confirmed: true } });
      expect(start.isError, JSON.stringify(start.content)).toBeFalsy();
      const { id } = JSON.parse((start.content as { text: string }[])[0].text);
      const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
        if (String(url).endsWith('/models')) return Response.json({ models: [{ slug: 'test', visibility: 'list' }] });
        if (String(url).endsWith('/responses')) {
          if (!plan.length) return Response.json({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }, { status: 429 });
          const event = { type: 'response.completed', response: { status: 'completed', output: [
            { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan.shift()) }] },
          ] } };
          return new Response('data: ' + JSON.stringify(event) + '\n\n');
        }
        if (String(url).includes('/models?')) return Response.json({ data: [{ id: local }] });
        if (!String(url).endsWith('/chat/completions')) throw new Error('Unexpected request');
        return Response.json({ choices: [{ message: { content: JSON.stringify(backup.shift()) } }] });
      });
      for (let i = 0; i < 8; i++) if (!await processApplicationStep()) break;
      request.mockRestore();
      const run = await ApplicationRun.findById(id).lean();
      expect(run?.status, run?.message).toBe('review');
      expect(run?.work?.agents).toMatchObject({ compact: true, strategy: 'Initial draft', feedback: 'Checked draft',
        models: { analyze: 'ChatGPT · test', write: 'ChatGPT · test', verify: local, letter: local },
        letterCheck: { model: local } });
      expect(run?.work?.letter).toBeDefined();
      expect(profile.paused).toMatchObject({ usageLimit: true });
      const events = await UsageEvent.find({ ownerId: owner, feature: { $ne: 'answer' }, requested: { $in: ['test', local] } }).sort({ at: 1 }).lean();
      expect(events.map(e => [e.provider, e.feature, e.success, e.fallback])).toEqual([
        ['chatgpt', 'analyze', true, false], ['chatgpt', 'write', true, false], ['chatgpt', 'verify', false, false],
        ['fcc', 'verify', true, true], ['fcc', 'letter', true, true], ['fcc', 'letterCheck', true, true],
      ]);
    } finally { vi.restoreAllMocks(); await client.close(); }
  });
});
