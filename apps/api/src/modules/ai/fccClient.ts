import { metered, readUsage } from './usage';
import { z } from 'zod';
import { agentModelFor, agentRoute, isFreeFccModel, type AiModelSettings } from '@jobnavigator/shared';
import { getEnv, type Env } from '../../config/env';
import { JSON_ONLY_NUDGE, parseModelJson, type LLMMessage } from './llm/llmClient';

const nemotron = 'nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b';
const kimi = 'tokenrouter/moonshotai/kimi-k3-free';
const groq = 'groq/openai/gpt-oss-120b';
const qwen = 'groq/qwen/qwen3.8-27b';
const routes = {
  analyze: ['gemini/models/gemini-3.1-flash-lite', 'cerebras/gpt-oss-120b', groq],
  keywords: ['groq/llama-3.3-70b-versatile', 'groq/openai/gpt-oss-20b', groq, 'ollama/qwen2.5:3b'],
  write: [nemotron, kimi, qwen],
  optimize: ['zenmux/deepseek/deepseek-v4-flash-free', groq],
  humanize: ['nararoute/kimi-k3-free', kimi, qwen, nemotron],
  verify: ['orcarouter/deepseek/deepseek-v4-flash-free', 'cerebras/gpt-oss-120b', groq],
  letter: [kimi, nemotron, 'xkiro/qwen/qwen3.7-flash:free', qwen],
};
const defaults = ['open_router/openrouter/free', 'kilo/kilo-auto/free', groq, 'ollama/qwen2.5:3b', 'ollama/qwen3.5:4b'];
export type FccTask = keyof typeof routes;

const freeNaraFlash = 'nararoute/glm-5.3-flash-free';
const freeGlm = 'open_router/z-ai/glm-5.3:free';
const freeIntellect = 'open_router/prime-intellect/intellect-4:free';
const freeFlint = 'open_router/recursive/flint-v1.1:free';
const freeFlash = 'zenmux/z-ai/glm-4.7-flash-free';
const freeMistral = 'nararoute/mistral-medium-free';
const localQwen = 'ollama/qwen3.5:4b';
const freeRoutes: Record<FccTask, string[]> = {
  analyze: [freeFlash, freeGlm],
  keywords: [localQwen, freeNaraFlash],
  write: [freeGlm, freeIntellect, freeNaraFlash, freeFlash],
  optimize: ['tokenrouter/deepseek/deepseek-v4.1-flash-1214-free', freeFlash],
  humanize: [freeMistral, freeFlash],
  verify: ['orcarouter/deepseek/deepseek-v4.1-flash-1214-free', freeGlm],
  letter: [freeIntellect, freeGlm, freeNaraFlash, freeFlash],
};
// Use a named model so the free router cannot pick a previously rejected route.
const freeBackups = [freeFlint, localQwen, 'ollama/qwen2.5:7b', 'ollama/qwen2.5:3b'];

export class FccError extends Error {
  constructor(message: string, readonly retryable = false, readonly retryAt?: number) {
    super(message);
  }
}

// A rejected completion may work with a different configured model. Do not
// requeue the same route during review or restart the worker step for it.
class FccModelRejection extends FccError {}

async function rejectionReason(response: Response) {
  // Providers can echo prompts or credentials. Only expose known categories.
  const body = await response.json().catch(() => null);
  const error = body?.error;
  const details = [error?.code, error?.param, error?.message, error, body?.detail, body?.message]
    .filter(value => typeof value === 'string').join(' ');
  if (/context[_ ]length|context window|too many (?:input )?tokens|prompt is too long/i.test(details)) {
    return 'The input exceeds the model’s context limit.';
  }
  if (/max_(?:completion_)?tokens|output token limit/i.test(details)) return 'The model rejected the output token limit.';
  if (/temperature/i.test(details)) return 'The model rejected the temperature setting.';
  if (/invalid model|model[_ ]not[_ ]found|no endpoints|unknown model/i.test(details)) return 'The model is unavailable on this route.';
  return 'The provider rejected the request.';
}

const catalog = z.object({ data: z.array(z.object({ id: z.string().min(1) })) });
const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

// Some FCC versions fail serializing Groq usage details in a non-streaming reply.
// Buffer the bounded stream until completion. Never parse reasoning as an edit.
async function readStream(response: Response) {
  const parts: string[] = [];
  let usage, model;
  for (const line of (await response.text()).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return { usage, model, choices: [{ message: { content: parts.join('') } }] };
    if (!data) continue;
    const chunk = JSON.parse(data);
    usage = chunk.usage ?? usage;
    model = chunk.model ?? model;
    if (chunk.error) throw new FccError('FCC interrupted the model stream.', true);
    const text = chunk.choices?.[0]?.delta?.content;
    if (typeof text === 'string') parts.push(text);
  }
  throw new FccError('FCC returned an incomplete response.', true);
}

function retryAt(value: string | null) {
  const seconds = value && /^\d+$/.test(value) ? Number(value) : undefined;
  const time = seconds === undefined ? Date.parse(value ?? '') : Date.now() + seconds * 1000;
  return Number.isFinite(time) && time > Date.now() ? time : Date.now() + 15_000;
}

export class FccClient {
  private readonly cooldown = new Map<string, number>();
  private cached?: { ids: string[]; until: number };

  constructor(private readonly env: Env = getEnv()) {}

  candidates(task: FccTask, freeOnly = false) {
    const key = ('FCC_MODEL_' + task.toUpperCase()) as `FCC_MODEL_${Uppercase<FccTask>}`;
    const preferred = this.env[key] || this.env.FCC_MODEL;
    const fallback = this.env.FCC_FALLBACK_MODELS?.split(',').map(s => s.trim()).filter(Boolean);
    if (freeOnly) {
      const primary = preferred && isFreeFccModel(preferred) ? [preferred] : freeRoutes[task];
      return [...new Set([...primary, ...(fallback ?? freeBackups)].filter(isFreeFccModel))];
    }
    return [...new Set([...(preferred ? [preferred] : routes[task]), ...(fallback ?? defaults)])];
  }

  private async request(path: string, signal?: AbortSignal, payload?: { model: string } & Record<string, unknown>) {
    const { FCC_BASE_URL, FCC_PROXY_ENABLED, FCC_API_KEY } = this.env;
    if (!FCC_PROXY_ENABLED) throw new FccError('Enable FCC_PROXY_ENABLED in .env.local and restart the API and worker.');
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(payload ? 120_000 : 5000);
    try {
      const response = await fetch(FCC_BASE_URL.replace(/\/+$/, '') + path, {
        method: payload ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          ...(payload && { 'Content-Type': 'application/json' }),
          ...(FCC_API_KEY && { Authorization: 'Bearer ' + FCC_API_KEY }),
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        const status = response.status;
        if (status === 400 && payload) {
          const reason = await rejectionReason(response);
          throw new FccModelRejection('FCC returned HTTP 400 for ' + payload.model + '. ' + reason
            + ' Choose a different model in Settings → AI models, then retry.');
        }
        await response.body?.cancel();
        if (status === 401 || status === 403) throw new FccError('FCC denied access. Check the proxy token and provider credentials.');
        if (status === 402) {
          if (payload) throw new FccModelRejection('FCC returned HTTP 402 for ' + payload.model
            + '. Check provider credits or choose a different model in Settings → AI models, then retry.');
          throw new FccError('FCC returned HTTP 402 while listing models. Check gateway billing and access in FCC Admin.');
        }
        const limited = status === 429 || status === 529;
        throw new FccError('FCC returned HTTP ' + status + '. Check the gateway and model settings.',
          limited || status >= 500 || status === 408 || status === 404,
          limited ? retryAt(response.headers.get('retry-after') ?? (status === 529 ? '120' : null)) : undefined);
      }
      if (payload && response.headers.get('content-type')?.includes('text/event-stream')) return await readStream(response);
      return await response.json();
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof FccError) throw error;
      throw new FccError('FCC did not respond with JSON. Check that fcc-server is running and retry.', true);
    }
  }

  async models(signal?: AbortSignal, refresh = false) {
    if (!refresh && this.cached && this.cached.until > Date.now()) return this.cached.ids;
    // The default view contains Claude aliases, the messages view lists provider/model IDs.
    const result = catalog.safeParse(await this.request('/models?view=messages', signal));
    if (!result.success) throw new FccError('Invalid FCC model list. Check FCC_BASE_URL.');
    const ids = result.data.data.map(m => m.id);
    this.cached = { ids, until: Date.now() + 30_000 };
    return ids;
  }

  async json<T>(task: FccTask, messages: LLMMessage[], schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    options: { signal?: AbortSignal; temperature?: number; maxTokens?: number; settings?: AiModelSettings; feature?: string; handoff?: boolean } = {}) {
    const { settings, signal } = options;
    const row = settings && agentModelFor(settings, task);
    const defaults = this.candidates(task, settings?.freeOnly);
    const cached = this.cached?.ids;
    const refresh = !!cached && !!row && [row.primary, row.fallback].some(id => id && !cached.includes(id));
    const ids = await this.models(signal, refresh);
    // Filter again at dispatch so even a stale or manually supplied override
    // cannot put a paid route into the retry plan.
    const available = new Set(settings?.freeOnly ? ids.filter(isFreeFccModel) : ids);
    const models = row && settings ? agentRoute(row, defaults, available, settings.automaticFallback)
      : defaults.filter(id => available.has(id));
    if (!models.length) {
      const kind = settings?.freeOnly ? 'free or local' : 'FCC';
      throw new FccError('No configured ' + kind + ' model for ' + (row?.agent ?? task) + '. Check Settings → AI models.');
    }
    // Count every actual review request, including fallback and JSON correction.
    // Other tasks retain their normal retry and repair behavior.
    const limit = task === 'verify' ? settings?.maxReviewAttempts : undefined;
    let attempts = 0;
    let failure: FccError | undefined;
    let repair = false;
    let earliest = Infinity;
    // A model on cooldown consumes no review attempt. Cycle through the
    // selected routes for bounded retries, stopping if none can be called.
    const plan = [...models];
    while (plan.length && (!limit || attempts < limit)) {
      const model = plan.shift()!;
      const until = this.cooldown.get(model);
      if (until && until > Date.now()) {
        earliest = Math.min(earliest, until);
        continue;
      }
      this.cooldown.delete(model);
      // These models count mandatory reasoning against the completion budget.
      const reasoning = model === freeGlm || model === freeIntellect;
      for (;;) {
        attempts++;
        try {
          const raw = await metered('fcc', model, options.feature ?? task, !!options.handoff || model !== models[0], async report => {
            const response = await this.request('/chat/completions', options.signal, {
              model, stream: true, stream_options: { include_usage: true }, temperature: options.temperature ?? 0.1,
              max_tokens: (options.maxTokens ?? 2200) + (reasoning ? 2048 : 0),
              ...(reasoning && { reasoning_effort: 'low' }),
              messages: repair ? [...messages, { role: 'user', content: JSON_ONLY_NUDGE + ' Use the specified fields and types.' }] : messages,
            });
            report(readUsage(response?.usage, response?.model));
            return response;
          });
          const data = completion.safeParse(raw);
          const content = data.success ? data.data.choices[0].message.content : '';
          const parsed = schema.safeParse(parseModelJson(content));
          if (parsed.success) return { value: parsed.data, model };
          if (!repair) {
            repair = true;
            if (!limit) continue;
          }
          failure = new FccError('FCC returned invalid fields for ' + task + '. Check the selected model.');
        } catch (error) {
          if (error instanceof FccModelRejection) {
            failure = error;
            break;
          }
          if (!(error instanceof FccError) || !error.retryable) throw error;
          if (error.retryAt) {
            this.cooldown.set(model, error.retryAt);
            earliest = Math.min(earliest, error.retryAt);
          }
          failure = error;
        }
        break;
      }
      if (limit && !(failure instanceof FccModelRejection) && !this.cooldown.has(model)) plan.push(model);
    }
    // Avoid another full worker retry after a bounded review. Discovery and
    // pre-existing cooldowns cost no attempts and can still be rescheduled.
    if (limit && attempts && failure) {
      throw new FccError('Review failed after ' + attempts + (attempts === 1 ? ' attempt. ' : ' attempts. ') + failure.message);
    }
    if (Number.isFinite(earliest)) throw new FccError('FCC rate limit reached. Retry after the provider cooldown.', true, earliest);
    throw failure!;
  }
}

// Share the model list and rate-limit windows across work claimed in this process.
let client: FccClient | undefined;
export const fccClient = () => client ??= new FccClient();
