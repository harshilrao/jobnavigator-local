import { getSetting } from '../../settings/settings.service';
import type { ZodType, ZodTypeDef } from 'zod';
import { metered, readUsage } from '../usage';
import mongoose from 'mongoose';

/** LLM Provider types */
export type LLMProvider = 'ollama' | 'claude_api' | 'openai' | 'openrouter' | 'lmstudio' | 'nvidia';

/** Feature-specific LLM config keys */
export const LLM_FEATURES = [
  'cv_tailor',
  'cover_letter',
  'email',
  'autofill',
  'pdf',
] as const;

export type LLMFeature = typeof LLM_FEATURES[number];

/** LLM Model configuration for a feature */
export interface LLMFeatureConfig {
  provider: LLMProvider;
  model: string;
  effort?: string; // For reasoning models
  apiKey?: string; // For providers requiring API keys
  baseUrl?: string; // For Ollama, LM Studio, OpenRouter
  /** For Claude API: cached prefix for prompt caching */
  cachedPrefix?: string;
}

/** Complete LLM configuration (primary + fallback) */
export interface LLMConfig {
  primary: LLMFeatureConfig;
  fallback?: LLMFeatureConfig;
}

/** LLM Message */
export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** LLM Response */
export interface LLMResponse {
  content: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    actualModel?: string;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  provider: LLMProvider;
  model: string;
}

/** Error from LLM */
export class LLMError extends Error {
  constructor(
    message: string,
    public provider: LLMProvider,
    public model: string,
    public retryable: boolean = false
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

/** Get LLM configuration for a feature from settings */
export async function getLLMConfig(
  accountId: string | mongoose.Types.ObjectId | null,
  feature: LLMFeature
): Promise<LLMConfig> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : new mongoose.Types.ObjectId(accountId ?? '');

  const primaryProvider = await getSetting(aid, `${feature}_llm_provider` as any)
    || (process.env.DOCUMENT_LLM_PROVIDER === 'nvidia' ? 'nvidia' : 'ollama');
  const defaultModel = primaryProvider === 'nvidia'
    ? process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct'
    : process.env.OLLAMA_MODEL || 'qwen2.5:3b';
  const primaryModel = await getSetting(aid, `${feature}_llm_model` as any) || defaultModel;
  const primaryEffort = await getSetting(aid, `${feature}_llm_effort` as any) || '';
  const primaryApiKey = await getSetting(aid, `${feature}_llm_api_key` as any) || '';
  const primaryBaseUrl = await getSetting(aid, `${feature}_llm_base_url` as any) || '';

  const fallbackProvider = await getSetting(aid, `${feature}_llm_fallback_provider` as any) || '';
  const fallbackModel = await getSetting(aid, `${feature}_llm_fallback_model` as any) || '';
  const fallbackEffort = await getSetting(aid, `${feature}_llm_fallback_effort` as any) || '';
  const fallbackApiKey = await getSetting(aid, `${feature}_llm_fallback_api_key` as any) || '';
  const fallbackBaseUrl = await getSetting(aid, `${feature}_llm_fallback_base_url` as any) || '';

  return {
    primary: {
      provider: primaryProvider as LLMProvider,
      model: primaryModel,
      effort: primaryEffort || undefined,
      apiKey: primaryApiKey || undefined,
      baseUrl: primaryBaseUrl || undefined,
    },
    fallback: fallbackProvider ? {
      provider: fallbackProvider as LLMProvider,
      model: fallbackModel,
      effort: fallbackEffort || undefined,
      apiKey: fallbackApiKey || undefined,
      baseUrl: fallbackBaseUrl || undefined,
    } : undefined,
  };
}

/** Call LLM with automatic fallback */
export async function callLLM(
  messages: LLMMessage[],
  config: LLMConfig,
  options?: {
    signal?: AbortSignal;
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    ollamaFormat?: Record<string, unknown>;
    cachedPrefix?: string; // For Claude API prompt caching
  }
): Promise<LLMResponse> {
  const { primary, fallback } = config;

  const dispatch = (choice: LLMFeatureConfig, backup: boolean) =>
    metered(choice.provider, choice.model, undefined, backup, async report => {
      const answer = await callProvider(choice, messages, options);
      if (answer.usage) report(readUsage(answer.usage, answer.usage.actualModel));
      return answer;
    });

  // Try primary first
  try {
    return await dispatch(primary, false);
  } catch (primaryError) {
    const err = primaryError as LLMError;

    // If not retryable or no fallback, throw
    if (!err.retryable || !fallback) {
      throw err;
    }

    // Try fallback
    console.log(`[LLM] Primary ${primary.provider}:${primary.model} failed (${err.message}), trying fallback ${fallback.provider}:${fallback.model}`);
    return await dispatch(fallback, true);
  }
}

/** Call a specific provider */
async function callProvider(
  providerConfig: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: {
    signal?: AbortSignal;
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    ollamaFormat?: Record<string, unknown>;
    cachedPrefix?: string;
  }
): Promise<LLMResponse> {
  switch (providerConfig.provider) {
    case 'ollama':
      return callOllama(providerConfig, messages, options);
    case 'claude_api':
      return callClaudeAPI(providerConfig, messages, options);
    case 'openai':
      return callOpenAI(providerConfig, messages, options);
    case 'nvidia':
      return callOpenAI(providerConfig, messages, options, 'nvidia');
    case 'openrouter':
      return callOpenRouter(providerConfig, messages, options);
    case 'lmstudio':
      return callLMStudio(providerConfig, messages, options);
    default:
      throw new LLMError(`Unknown provider: ${providerConfig.provider}`, providerConfig.provider, providerConfig.model);
  }
}

/** Call Ollama */
async function callOllama(
  config: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean; signal?: AbortSignal; ollamaFormat?: Record<string, unknown> }
): Promise<LLMResponse> {
  const baseUrl = config.baseUrl || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  const url = `${baseUrl}/api/chat`;

  const payload: any = {
    model: config.model,
    messages: messages.map(m => ({ role: m.role, content: m.content })),
    stream: false,
    options: {
      temperature: options?.temperature ?? 0.1,
      num_predict: options?.maxTokens ?? 4000,
    },
  };

  if (options?.jsonMode) {
    payload.format = options.ollamaFormat ?? 'json';
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
    });
  } catch {
    throw new LLMError('Ollama did not respond. Check that it is running and that the configured URL and model are available.', 'ollama', config.model, true);
  }

  if (!response.ok) {
    const message = response.status === 404
      ? `Ollama model "${config.model}" is unavailable. Check that it is installed and selected in Settings.`
      : `Ollama returned HTTP ${response.status}.`;
    throw new LLMError(message, 'ollama', config.model, response.status >= 500 || response.status === 404);
  }

  const data = await response.json();
  return {
    content: data.message?.content || '',
    usage: data.prompt_eval_count == null || data.eval_count == null ? undefined : {
      inputTokens: data.prompt_eval_count,
      outputTokens: data.eval_count,
    },
    provider: 'ollama',
    model: config.model,
  };
}

/** Call Claude API with prompt caching support */
async function callClaudeAPI(
  config: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    cachedPrefix?: string;
  }
): Promise<LLMResponse> {
  const apiKey = config.apiKey || process.env.CLAUDE_API_KEY;
  if (!apiKey) {
    throw new LLMError('Claude API key not configured', 'claude_api', config.model, false);
  }

  const url = 'https://api.anthropic.com/v1/messages';

  // Build messages for Anthropic format
  const anthropicMessages = messages.map(m => ({
    role: m.role === 'system' ? 'user' : m.role, // System messages go as user with special prefix
    content: m.role === 'system' ? `[SYSTEM]\n${m.content}` : m.content,
  }));

  // Handle prompt caching: if cachedPrefix provided, add cache_control to the last message
  // of the prefix section (typically the system + resume + preferences)
  const requestBody: any = {
    model: config.model,
    messages: anthropicMessages,
    max_tokens: options?.maxTokens ?? 4000,
    temperature: options?.temperature ?? 0.1,
  };

  if (options?.cachedPrefix) {
    // Find the message containing the cached prefix and add cache_control
    // For now, we'll add it to the first user message after system
    // In practice, this should be the message that contains the stable prefix
    requestBody.messages[1] = {
      ...requestBody.messages[1],
      content: [
        { type: 'text', text: options.cachedPrefix, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: requestBody.messages[1].content.replace(options.cachedPrefix, '') },
      ],
    };
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const error = await response.text();
    const retryable = response.status >= 500 || response.status === 429;
    throw new LLMError(`Claude API error: ${error}`, 'claude_api', config.model, retryable);
  }

  const data = await response.json();
  return {
    content: data.content?.[0]?.text || '',
    usage: !data.usage ? undefined : {
      actualModel: data.model,
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      cacheReadTokens: data.usage?.cache_read_input_tokens,
      cacheWriteTokens: data.usage?.cache_creation_input_tokens,
    },
    provider: 'claude_api',
    model: config.model,
  };
}

/** Call OpenAI-compatible chat APIs. */
async function callOpenAI(
  config: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean },
  provider: 'openai' | 'nvidia' = 'openai',
): Promise<LLMResponse> {
  const apiKey = provider === 'nvidia' ? process.env.NVIDIA_API_KEY : config.apiKey || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new LLMError(`${provider === 'nvidia' ? 'NVIDIA' : 'OpenAI'} API key not configured`, provider, config.model);
  }

  const baseUrl = provider === 'nvidia' ? 'https://integrate.api.nvidia.com/v1' : config.baseUrl || 'https://api.openai.com/v1';
  const url = `${baseUrl}/chat/completions`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: messages.map(m => ({ role: m.role, content: m.content })),
        temperature: options?.temperature ?? 0.1,
        max_tokens: options?.maxTokens ?? 4000,
        response_format: options?.jsonMode ? { type: 'json_object' } : undefined,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new LLMError(`${provider} did not respond.`, provider, config.model, true);
  }

  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 429;
    throw new LLMError(`${provider} returned HTTP ${response.status}.`, provider, config.model, retryable);
  }

  const data = await response.json();
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: !data.usage ? undefined : {
      actualModel: data.model,
      cost: data.usage.cost,
      prompt_tokens_details: data.usage.prompt_tokens_details,
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
    },
    provider,
    model: config.model,
  };
}

/** Call OpenRouter API */
async function callOpenRouter(
  config: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean }
): Promise<LLMResponse> {
  const apiKey = config.apiKey || process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new LLMError('OpenRouter API key not configured', 'openrouter', config.model, false);
  }

  const baseUrl = config.baseUrl || 'https://openrouter.ai/api/v1';
  const url = `${baseUrl}/chat/completions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': 'http://localhost:5173',
      'X-Title': 'JobNavigator',
    },
    body: JSON.stringify({
      model: config.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      temperature: options?.temperature ?? 0.1,
      max_tokens: options?.maxTokens ?? 4000,
      response_format: options?.jsonMode ? { type: 'json_object' } : undefined,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    const retryable = response.status >= 500 || response.status === 429;
    throw new LLMError(`OpenRouter error: ${error}`, 'openrouter', config.model, retryable);
  }

  const data = await response.json();
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: !data.usage ? undefined : {
      actualModel: data.model,
      cost: data.usage.cost,
      prompt_tokens_details: data.usage.prompt_tokens_details,
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
    },
    provider: 'openrouter',
    model: config.model,
  };
}

/** Call LM Studio (local OpenAI-compatible) */
async function callLMStudio(
  config: LLMFeatureConfig,
  messages: LLMMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean }
): Promise<LLMResponse> {
  const baseUrl = config.baseUrl || 'http://localhost:1234/v1';
  const url = `${baseUrl}/chat/completions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      temperature: options?.temperature ?? 0.1,
      max_tokens: options?.maxTokens ?? 4000,
      response_format: options?.jsonMode ? { type: 'json_object' } : undefined,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    const retryable = response.status >= 500;
    throw new LLMError(`LM Studio error: ${error}`, 'lmstudio', config.model, retryable);
  }

  const data = await response.json();
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: !data.usage ? undefined : {
      actualModel: data.model,
      cost: data.usage.cost,
      prompt_tokens_details: data.usage.prompt_tokens_details,
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
    },
    provider: 'lmstudio',
    model: config.model,
  };
}

/** JSON parsing utilities (tolerant, like remote's model_json.py) */

export class ModelReplyError extends Error {
  constructor(message: string, public rawReply: string) {
    super(message);
    this.name = 'ModelReplyError';
  }
}

/** Find first balanced JSON object in text (handles nested braces, strings, escapes) */
export function firstJsonObject(text: string): string | null {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      escape = false;
      continue;
    }

    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }

    if (ch === '"' && !escape) {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}') {
        if (depth > 0) {
          depth--;
          if (depth === 0 && start !== -1) {
            return text.slice(start, i + 1);
          }
        }
      }
    }
  }

  return null;
}

/** Parse JSON from model reply - tries first balanced object, then whole reply */
export function parseModelJson<T>(reply: string): T | null {
  // Try first balanced object
  const firstObj = firstJsonObject(reply);
  if (firstObj) {
    try {
      return JSON.parse(firstObj) as T;
    } catch {
      // Fall through to whole reply
    }
  }

  // Try whole reply
  try {
    return JSON.parse(reply) as T;
  } catch {
    return null;
  }
}

/** Require valid JSON from model reply - throws ModelReplyError on failure */
export function requireModelJson<T>(reply: string): T {
  const parsed = parseModelJson<T>(reply);
  if (!parsed) {
    throw new ModelReplyError(
      'Model did not return valid JSON. Please try again.',
      reply
    );
  }
  return parsed;
}

/** Nudge message for retry on JSON parse failure */
export const JSON_ONLY_NUDGE = 'Reply with ONLY the JSON object. No prose, no markdown, no code fences.';

/** Request JSON and give the model one retry for a malformed reply. */
export async function callLLMWithJson<T>(
  messages: LLMMessage[],
  config: LLMConfig,
  options?: {
    signal?: AbortSignal;
    onRetry?: () => Promise<void>;
    temperature?: number;
    maxTokens?: number;
    cachedPrefix?: string;
    schema?: ZodType<T, ZodTypeDef, unknown>;
    ollamaFormat?: Record<string, unknown>;
  },
): Promise<T> {
  const { schema, onRetry, ...requestOptions } = options ?? {};
  const parse = (reply: string): T => {
    const json = requireModelJson<T>(reply);
    if (!schema) return json;
    const result = schema.safeParse(json);
    if (!result.success) throw new ModelReplyError('Model returned invalid fields. Please try again.', reply);
    return result.data;
  };
  const response = await callLLM(messages, config, { ...requestOptions, jsonMode: true });
  try {
    return parse(response.content);
  } catch {
    options?.signal?.throwIfAborted();
    await onRetry?.();
    const retryResponse = await callLLM([
      ...messages,
      { role: 'user', content: `${JSON_ONLY_NUDGE} Include the fields and types specified above.` },
    ], config, { ...requestOptions, jsonMode: true });
    return parse(retryResponse.content);
  }
}
