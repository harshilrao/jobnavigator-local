import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CanonicalResumeSchema, defaultAiModelSettings, planOptions, resumeMatch } from '@jobnavigator/shared';
import { getEnv } from '../src/config/env';
import { activePlan, agentJson } from '../src/modules/ai/chatgpt/inference';
import * as store from '../src/modules/ai/chatgpt/store';
import * as fcc from '../src/modules/ai/fccClient';
import { runAgent } from '../src/modules/applications/run.agents';
import type { RunWork } from '../src/modules/applications/run.model';
import { prepareDraft } from '../src/modules/resumes/autopilot/optimizer';
import { composeApplicationLetter } from '../src/modules/resumes/tailor/coverLetterGenerate.service';

vi.mock('../src/modules/jobs/job.service', () => ({ getJob: async () => ({ title: 'Developer', description: 'SQL' }) }));
vi.mock('../src/modules/resumes/resume.service', () => ({
  getDefaultCoverLetterTemplate: async () => ({}), buildHtml: () => '<p>Letter</p>',
}));
vi.mock('../src/modules/settings/settings.service', () => ({
  getSetting: async () => null, resolveVoiceInstruction: async () => ({ instruction: 'Be concise.' }),
}));

const owner = '0123456789abcdef01234567';
const free = 'ollama/qwen2.5:3b';
const limit = { code: 'subscription_sharing_usage_limit_exceeded' };
const catalog = () => Response.json({ models: [
  { slug: 'other', visibility: 'list' },
  { slug: 'hidden-astra', visibility: 'hide' },
  { slug: 'model-123', display_name: 'GPT-6.3 Astra', visibility: 'list' },
] });
const stream = (event: unknown) => new Response('data: ' + JSON.stringify(event) + '\n\n');
const success = (value: unknown) => stream({ type: 'response.completed', response: {
  status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
} });
const discovery = () => Response.json({ data: [{ id: 'paid/model' }, { id: free }] });
const reply = () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
const request = vi.fn<typeof fetch>();
const fallback = vi.fn();
let profile: store.Profile;
const settings = { ...defaultAiModelSettings(), freeOnly: false, maxReviewAttempts: 1 };
const ask = async (task: Parameters<typeof agentJson>[1], automaticFallback = true) =>
  agentJson(await activePlan(owner), task, [{ role: 'user', content: 'Test' }], z.object({ ok: z.boolean() }),
    { settings: { ...settings, automaticFallback } }, fallback);

beforeEach(() => {
  profile = {
    id: 'account', client: 'test',
    options: planOptions.parse({ enabled: true, astraFirst: true, models: { write: null, verify: '', letter: 'other' } }),
    session: { access: 'test', identity: '', expires: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'] },
  };
  const data = { active: profile.id, profiles: [profile] };
  vi.spyOn(store, 'accounts').mockImplementation(async () => structuredClone(data));
  vi.spyOn(store, 'update').mockImplementation(async (_owner, edit) => edit(data));
  vi.spyOn(fcc, 'fccClient').mockReturnValue(new fcc.FccClient({
    ...getEnv(), FCC_PROXY_ENABLED: true, FCC_MODEL: 'paid/model', FCC_FALLBACK_MODELS: 'paid/model,' + free,
    FCC_BASE_URL: 'http://localhost:8082/v1',
  }));
  vi.stubGlobal('fetch', request.mockReset());
  fallback.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses the first visible Astra for every resume stage, the letter and its separate factual check', async () => {
  const description = 'Required skills: SQL';
  const resume = CanonicalResumeSchema.parse({ basics: { name: 'Pat', summary: 'I use SQL.' }, skills: [{ name: 'SQL' }] });
  const { run: optimizer, draft } = prepareDraft('test', resume, description, []);
  const work: RunWork = { optimizer, draft, best: draft, original: resumeMatch(resume, description, []),
    sourceId: owner, sourceName: 'Test', inputHash: '', scoreVersion: 1, useOriginal: false, questions: [], additional: '',
    agents: { models: {}, requirements: [], keywords: [], edits: {} } };
  for (const value of [{ requirements: ['SQL'] }, { keywords: ['SQL'] }, { edits: [] }, { edits: [] },
    { edits: [] }, { body_paragraphs: ['I use SQL.'] }, { verdicts: ['keep'] }]) {
    request.mockResolvedValueOnce(catalog()).mockResolvedValueOnce(success(value));
  }
  const signal = new AbortController().signal;
  for (const step of ['analyze', 'keywords', 'write', 'optimize', 'verify'] as const) {
    await runAgent(step, work, signal, settings, undefined, owner);
    expect(work.agents?.models[step]).toBe('ChatGPT · model-123');
  }
  const onChecked = vi.fn();
  await composeApplicationLetter(owner, 'job', owner, work.draft, [], { signal, onChecked });
  expect(onChecked).toHaveBeenCalledWith('ChatGPT · model-123', expect.objectContaining({ model: 'ChatGPT · model-123' }));
  expect(request).toHaveBeenCalledTimes(14);
  for (const [url, init] of request.mock.calls.filter(([, init]) => init?.body)) {
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'model-123', store: false, stream: true });
  }
});

it.each(['http', 'stream'])('hands off the current review and subsequent steps after a %s limit until resumed', async kind => {
  const denied = kind === 'http' ? Response.json({ error: limit }, { status: 429 })
    : stream({ type: 'response.failed', response: { error: limit } });
  request.mockResolvedValueOnce(catalog()).mockResolvedValueOnce(denied)
    .mockResolvedValueOnce(discovery()).mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
  await expect(ask('verify')).resolves.toMatchObject({ model: free });
  await expect(ask('letter')).resolves.toMatchObject({ model: free });
  expect(fallback).toHaveBeenCalledWith(expect.stringContaining('usage limit'));
  expect(request).toHaveBeenCalledTimes(5);
  for (const [, init] of request.mock.calls.slice(3)) {
    expect(JSON.parse(String(init?.body)).model).toBe(free);
  }
  delete profile.paused;
  request.mockResolvedValueOnce(catalog()).mockResolvedValueOnce(success({ ok: true }));
  await expect(ask('analyze')).resolves.toMatchObject({ model: 'ChatGPT · model-123' });
});

it('honors disabled fallback even when the plan is paused', async () => {
  request.mockResolvedValueOnce(Response.json({ error: limit }, { status: 429 }));
  await expect(ask('keywords', false)).rejects.toThrow('usage limit');
  await expect(ask('write', false)).rejects.toThrow('usage limit');
  expect(request).toHaveBeenCalledTimes(1);
  expect(fallback).not.toHaveBeenCalled();
});

it('does not switch providers for transient throttling, missing Astra or invalid output', async () => {
  request.mockResolvedValueOnce(Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ models: [{ slug: 'other', visibility: 'list' }] }))
    .mockResolvedValueOnce(catalog()).mockResolvedValueOnce(success({ wrong: true }));
  await expect(ask('write')).rejects.toThrow('rate limited');
  await expect(ask('write')).rejects.toThrow('Astra');
  await expect(ask('letterCheck')).rejects.toThrow('invalid fields');
  expect(profile.paused).toBeUndefined();
  expect(fallback).not.toHaveBeenCalled();
});

it('keeps legacy role choices, analysis and letter checks unchanged without Astra first', async () => {
  delete profile.options.astraFirst;
  request.mockResolvedValueOnce(discovery()).mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(reply()).mockResolvedValueOnce(catalog()).mockResolvedValueOnce(success({ ok: true }));
  for (const task of ['analyze', 'write', 'letterCheck'] as const) {
    await expect(ask(task)).resolves.toMatchObject({ model: free });
  }
  await expect(ask('letter')).resolves.toMatchObject({ model: 'ChatGPT · other' });
  expect(fallback).not.toHaveBeenCalled();
});

it('runs five stages on a visible non-Astra model and excludes unsupported skills and figures', async () => {
  profile.options = { ...profile.options, astraFirst: false, planFirst: 'other', compact: true };
  const description = 'Required skills: SQL and Python';
  const resume = CanonicalResumeSchema.parse({ basics: { name: 'Pat', summary: 'I use SQL.' }, skills: [{ name: 'SQL' }] });
  const { run: optimizer, draft } = prepareDraft('test', resume, description, []);
  const work: RunWork = { optimizer, draft, best: draft, original: resumeMatch(resume, description, []),
    sourceId: owner, sourceName: 'Test', inputHash: '', scoreVersion: 1, useOriginal: false, questions: [], additional: '',
    agents: { models: {}, requirements: [], keywords: [], edits: {} } };
  for (const value of [
    { requirements: ['SQL', 'Fabricated'], keywords: ['SQL', 'Python'], resumeSkills: ['Python', 'Java'] },
    { edits: [{ id: 'summary', text: 'Improved SQL latency by 50%.' }] },
    { edits: [], note: 'Checked' }, { body_paragraphs: ['I use SQL.'] }, { verdicts: ['keep'] },
  ]) request.mockResolvedValueOnce(catalog()).mockResolvedValueOnce(success(value));
  const signal = new AbortController().signal;
  for (const step of ['analyze', 'write', 'verify'] as const) await runAgent(step, work, signal, settings, undefined, owner);
  expect(work.agents).toMatchObject({ compact: true, requirements: ['SQL'], feedback: 'Checked', edits: { write: { rejected: 1 } } });
  expect(work.draft.skills.map(s => s.name)).toEqual(['SQL']);
  expect(work.draft.basics.summary).toBe('I use SQL.');
  await composeApplicationLetter(owner, 'job', owner, work.draft, [], { signal, onChecked: vi.fn() });
  const calls = request.mock.calls.filter(([, init]) => init?.body);
  expect(calls).toHaveLength(5);
  expect(calls.every(([, init]) => JSON.parse(String(init?.body)).model === 'other')).toBe(true);
});

it('keeps a temporary usage check failure on the plan and hands off only at a confirmed limit', async () => {
  profile.options = { ...profile.options, astraFirst: false, planFirst: '' };
  request.mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(Response.json({ error: { code: 'subscription_sharing_usage_unavailable' } }, { status: 503 }))
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(stream({ type: 'response.failed', response: { error: limit } }))
    .mockResolvedValueOnce(discovery()).mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
  await expect(ask('write')).rejects.toMatchObject({ retryable: true });
  expect(profile.paused).toBeUndefined();
  expect(fallback).not.toHaveBeenCalled();
  await expect(ask('verify')).resolves.toMatchObject({ model: free });
  await expect(ask('answer')).resolves.toMatchObject({ model: free });
  expect(request).toHaveBeenCalledTimes(7);
});
