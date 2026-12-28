import { z } from 'zod';
import { metered, readUsage } from '../usage';
import { firstAstraModel, usesPlanFirst, type AgentStep, type AiModelSettings, type PlanModel } from '@jobnavigator/shared';
import { FccError, fccClient } from '../fccClient';
import { parseModelJson, type LLMMessage } from '../llm/llmClient';
import { accessToken, resource } from './session';
import { accounts, current, granted, update, type Profile } from './store';

export async function activePlan(owner: string) {
  const p = current(await accounts(owner));
  if (p?.options.enabled && usesPlanFirst(p.options) && !granted(p)) {
    throw new FccError('Reconnect ChatGPT in Settings to use your plan first.');
  }
  return p?.options.enabled && granted(p) ? { owner, profile: p } : undefined;
}

class PlanUsageLimit extends FccError {}

async function problem(owner: string, id: string, token: string, code?: string, status?: number): Promise<never> {
  // A generic 429 may just be transient throttling. Only a confirmed plan
  // limit should pause the account and route a plan-first run to FCC.
  const limit = code === 'subscription_sharing_usage_limit_exceeded';
  const invalid = status === 401 || code === 'subscription_sharing_invalid_user';
  const forbidden = status === 403 || code === 'subscription_sharing_user_not_eligible';
  if (limit || invalid || forbidden) {
    const message = limit ? 'ChatGPT usage limit reached. Check Manage usage in Settings, then resume plan requests.'
      : invalid ? 'Reconnect ChatGPT in Settings to renew access.'
      : 'ChatGPT plan usage isn’t available for this account or request. Check the plan and permissions in Settings.';
    await update(owner, data => {
      const profile = data.profiles.find(p => p.id === id);
      if (profile?.session?.access === token) {
        profile.paused = limit ? { usageLimit: true, message } : message;
        if (invalid) delete profile.session;
      }
    });
    throw limit ? new PlanUsageLimit(message) : new FccError(message);
  }
  if (status === 503 || code === 'subscription_sharing_usage_unavailable') {
    throw new FccError('ChatGPT usage is temporarily unavailable. Retry later.', true);
  }
  if (status === 429) throw new FccError('ChatGPT is temporarily rate limited. Retry later.', true);
  throw new FccError('ChatGPT could not complete this request. Check Settings or retry later.');
}

async function request(owner: string, id: string, signal?: AbortSignal, body?: object) {
  const token = await accessToken(owner, id);
  const timeout = AbortSignal.timeout(body ? 150000 : 15000);
  const response = await fetch(resource + (body ? '/responses' : '/models'), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
    redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    return problem(owner, id, token, error?.error?.code ?? error?.code, response.status);
  }
  return { response, token };
}

const catalog = z.object({ models: z.array(z.object({
  visibility: z.string().optional(), slug: z.string().min(1), display_name: z.string().optional(),
})) });
export async function planModels(owner: string, id: string, signal?: AbortSignal): Promise<PlanModel[]> {
  const { response } = await request(owner, id, signal);
  const { models } = catalog.parse(await response.json());
  return models.filter(m => m.visibility === 'list').map(m => ({ slug: m.slug, display_name: m.display_name || m.slug }));
}

async function complete(owner: string, profile: Profile, task: string, preferred: string, messages: LLMMessage[], signal?: AbortSignal) {
  if (profile.paused) {
    throw typeof profile.paused === 'string' ? new FccError(profile.paused) : new PlanUsageLimit(profile.paused.message);
  }
  const models = await planModels(owner, profile.id, signal);
  const model = profile.options.astraFirst ? firstAstraModel(models)?.slug : preferred || models[0]?.slug;
  if (profile.options.astraFirst && !model) throw new FccError('ChatGPT does not list an Astra model for this account.');
  if (!model || !models.some(m => m.slug === model)) throw new FccError('Choose an available ChatGPT model in Settings.');
  return metered('chatgpt', model, task, false, async report => {
    const result = await generate(owner, profile, model, messages, signal);
    report(readUsage(result.usage, result.actual));
    return { model: 'ChatGPT · ' + model, content: result.content };
  });
}

async function generate(owner: string, profile: Profile, model: string, messages: LLMMessage[], signal?: AbortSignal) {
  const { response, token } = await request(owner, profile.id, signal, {
    model, store: false, stream: true,
    instructions: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
    input: messages.filter(m => m.role !== 'system').map(({ role, content }) => ({ role, content })),
  });
  if (!response.body) throw new FccError('ChatGPT returned an empty stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length > 8000000 || output.length > 500000) throw new FccError('ChatGPT returned too much text.');
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : blocks.pop()!;
      for (const block of blocks) {
        const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') output += event.delta;
        if (event.type === 'response.completed') {
          if (event.response?.status !== 'completed') throw new FccError('ChatGPT did not finish the response.');
          const final = event.response.output?.filter((item: {type: string}) => item.type === 'message')
            .flatMap((item: {content: unknown[]}) => item.content)
            .filter((part: {type: string}) => part.type === 'output_text')
            .map((part: {text: string}) => part.text).join('');
          return { content: final || output, usage: event.response.usage, actual: event.response.model };
        }
        if (event.type === 'error' || event.type === 'response.failed' || event.type === 'response.incomplete') {
          return problem(owner, profile.id, token, event.response?.error?.code ?? event.error?.code ?? event.code);
        }
      }
      if (done) throw new FccError('ChatGPT disconnected before completing the response.');
    }
  } finally { await reader.cancel().catch(() => {}); }
}

// Keep the route selection on the server. A failed plan request can use only
// explicitly free/local FCC models, and only if automatic fallback is enabled.
export async function agentJson<T>(plan: Awaited<ReturnType<typeof activePlan>>, task: AgentStep | 'letterCheck' | 'answer', messages: LLMMessage[],
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  options: { settings: AiModelSettings; signal?: AbortSignal; maxTokens?: number; temperature?: number },
  onFallback: (reason: string) => void) {
  const profile = plan?.profile;
  const role = task === 'letterCheck' ? 'verify' : task === 'answer' ? 'write' : task;
  const preferred = profile?.options.astraFirst ? '' : profile?.options.planFirst != null ? profile.options.planFirst
    : task === 'answer' ? profile?.options.models.write : task === 'write' || task === 'verify' || task === 'letter' ? profile?.options.models[task] : null;
  const settings = profile ? { ...options.settings, freeOnly: true } : options.settings;
  let fallback: string | undefined;
  if (plan && preferred != null) {
    try {
      const result = await complete(plan.owner, plan.profile, task, preferred, messages, options.signal);
      options.signal?.throwIfAborted();
      const parsed = schema.safeParse(parseModelJson(result.content));
      if (!parsed.success) throw new FccError('ChatGPT returned invalid fields for ' + task + '.');
      return { model: result.model, value: parsed.data };
    } catch (error) {
      options.signal?.throwIfAborted();
      const problem = error instanceof FccError ? error : new FccError('ChatGPT is unavailable. Check your connection in Settings.');
      if (!settings.automaticFallback || (usesPlanFirst(plan.profile.options) && !(problem instanceof PlanUsageLimit))) throw problem;
      // A denied request produced no review, so the free reviewer still has its full budget.
      if (role === 'verify' && !plan.profile.paused && !(problem instanceof PlanUsageLimit)) {
        if (settings.maxReviewAttempts <= 1) throw problem;
        settings.maxReviewAttempts--;
      }
      fallback = problem.message;
      onFallback(fallback);
    }
  }
  try {
    return await fccClient().json(role, messages, schema, { ...options, settings, feature: task, handoff: !!fallback });
  } catch (error) {
    if (!fallback || !(error instanceof FccError)) throw error;
    throw new FccError(fallback + ' Free fallback failed. ' + error.message, error.retryable, error.retryAt);
  }
}
