import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getEnv } from '../src/config/env';
import { FccClient } from '../src/modules/ai/fccClient';

const env = { ...getEnv(), FCC_PROXY_ENABLED: true, FCC_BASE_URL: 'http://127.0.0.1:8082/v1/',
  FCC_API_KEY: 'fixture-token', FCC_MODEL: 'primary/one', FCC_FALLBACK_MODELS: 'missing/model,backup/two' };
const messages = [{ role: 'user' as const, content: 'Return JSON' }];
const schema = z.object({ keywords: z.array(z.string()) });
const models = () => Response.json({ data: [{ id: 'primary/one' }, { id: 'backup/two' }] });
const reply = (content = '{"keywords":["SQL"]}') => Response.json({ choices: [{ message: { content } }] });

afterEach(() => { vi.unstubAllGlobals(); });

it('assembles only completed message deltas, ignoring reasoning and usage frames', async () => {
  const stream = (text: string) => new Response(text, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  const delta = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n';
  const fetch = vi.fn().mockResolvedValueOnce(models())
    .mockResolvedValueOnce(stream(delta('{"keywords":["unfinished"]}')))
    .mockResolvedValueOnce(stream('data: {"choices":[{"delta":{"reasoning_content":"{}"}}]}\n\n'
      + delta('{"keywords":[') + delta('"SQL"]}') + 'data: {"choices":[]}\n\ndata: [DONE]\n\n'));
  vi.stubGlobal('fetch', fetch);
  const client = new FccClient(env);
  await expect(client.json('write', messages, schema)).resolves.toEqual({ model: 'backup/two', value: { keywords: ['SQL'] } });
  expect(JSON.parse(fetch.mock.calls[1][1].body).stream).toBe(true);
});

it('does not contact a disabled gateway or accept unknown model ids', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(models());
  vi.stubGlobal('fetch', fetch);
  const disabled = new FccClient({ ...env, FCC_PROXY_ENABLED: false });
  await expect(disabled.json('write', messages, schema)).rejects.toThrow('FCC_PROXY_ENABLED');
  expect(fetch).not.toHaveBeenCalled();
  const missing = new FccClient({ ...env, FCC_MODEL: 'unknown', FCC_FALLBACK_MODELS: '' });
  await expect(missing.json('write', messages, schema)).rejects.toThrow('No configured FCC model');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('authenticates discovery and chat, skips missing models and respects a 429 cooldown across requests', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(models())
    .mockResolvedValueOnce(new Response('private provider error', { status: 429, headers: { 'Retry-After': '60' } }))
    .mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
  vi.stubGlobal('fetch', fetch);
  const client = new FccClient(env);
  for (let i = 0; i < 2; i++) {
    await expect(client.json('verify', messages, schema)).resolves.toEqual({ model: 'backup/two', value: { keywords: ['SQL'] } });
  }
  expect(fetch.mock.calls[0][0]).toBe('http://127.0.0.1:8082/v1/models?view=messages');
  for (const [, options] of fetch.mock.calls) expect(options.headers.Authorization).toBe('Bearer fixture-token');
  expect(fetch.mock.calls.slice(1).map(([url, options]) => {
    expect(url).toBe('http://127.0.0.1:8082/v1/chat/completions');
    return JSON.parse(options.body).model;
  })).toEqual(['primary/one', 'backup/two', 'backup/two']);
});

it('limits JSON repair, validates fields and applies a role override before fallback', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(models()).mockResolvedValueOnce(reply('not json'))
    .mockResolvedValueOnce(reply('{"keywords":false}')).mockResolvedValueOnce(reply());
  vi.stubGlobal('fetch', fetch);
  const client = new FccClient({ ...env, FCC_MODEL_VERIFY: 'backup/two', FCC_FALLBACK_MODELS: 'primary/one' });
  await expect(client.json('verify', messages, schema)).resolves.toMatchObject({ model: 'primary/one' });
  expect(fetch.mock.calls.slice(1).map(([, options]) => JSON.parse(options.body).model))
    .toEqual(['backup/two', 'backup/two', 'primary/one']);
  expect(JSON.parse(fetch.mock.calls[2][1].body).messages).toHaveLength(2);
});

it('keeps credential errors private and stops before fallback on cancellation', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(models())
    .mockResolvedValueOnce(new Response('private details', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  const client = new FccClient(env);
  await expect(client.json('letter', messages, schema)).rejects.toMatchObject({
    message: 'FCC denied access. Check the proxy token and provider credentials.', retryable: false,
  });
  const abort = new AbortController();
  fetch.mockImplementationOnce(() => { abort.abort(); throw new Error('interrupted'); });
  await expect(client.json('letter', messages, schema, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(3);
});
