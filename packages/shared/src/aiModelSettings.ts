import { z } from 'zod';
import type { AgentStep } from './applicationRun';

export const agentNames = {
  analyze: 'JD Analyzer',
  keywords: 'Skills Agent',
  write: 'Resume Writer',
  optimize: 'ATS Optimizer',
  humanize: 'Humanizer',
  verify: 'Resume Reviewer',
  letter: 'Cover Letter Writer',
} as const satisfies Record<AgentStep, string>;

export const agentSteps = Object.keys(agentNames) as AgentStep[];
export const reviewAttemptLimit = 5;
const names = Object.values(agentNames);

// Only recognize direct, explicitly free variants. A provider having a free
// tier says nothing about the billing status of an individual API key.
export function isFreeFccModel(id: string) {
  if (id.startsWith('ollama/')) return id.length > 7 && !/(?:^|[-/:])cloud(?:$|[-/:])/i.test(id);
  if (id === 'open_router/openrouter/free' || id === 'orcarouter/orcarouter/free') return true;
  if (id.startsWith('open_router/')) return id.endsWith(':free');
  return /^(?:zenmux|nararoute|orcarouter|tokenrouter)\/.+[-:]free$/.test(id);
}

const model = z.string().trim().min(1).max(256).regex(/^\S+$/).nullable();
const agentModel = z.object({
  agent: z.enum([names[0], ...names.slice(1)]),
  primary: model,
  fallback: model,
}).strict();

export const aiModelSettingsSchema = z.object({
  provider: z.literal('fcc'),
  freeOnly: z.boolean().default(true),
  automaticFallback: z.boolean(),
  maxReviewAttempts: z.number().int().min(1).max(reviewAttemptLimit),
  agents: z.array(agentModel).max(names.length),
}).strict().refine(value => new Set(value.agents.map(row => row.agent)).size === value.agents.length,
  'Configure each agent only once.')
  .refine(value => !value.automaticFallback || !value.agents.some(row => row.primary && row.primary === row.fallback),
    'Choose different primary and fallback models.')
  .refine(value => !value.freeOnly || value.agents.every(row =>
    (!row.primary || isFreeFccModel(row.primary)) && (!row.fallback || isFreeFccModel(row.fallback))),
    'Choose a free model or a local Ollama model for both primary and fallback.');

export type AiModelSettings = z.infer<typeof aiModelSettingsSchema>;
export type AgentModel = AiModelSettings['agents'][number];
export interface AiModelSettingsView {
  settings: AiModelSettings;
  defaults: Record<AgentStep, string[]>;
  freeDefaults: Record<AgentStep, string[]>;
}

export function defaultAiModelSettings(): AiModelSettings {
  return {
    provider: 'fcc', freeOnly: true, automaticFallback: true, maxReviewAttempts: 2,
    agents: names.map(agent => ({ agent, primary: null, fallback: null })),
  };
}

// A missing row (e.g. older settings without the Skills Agent) inherits the server route.
export function agentModelFor(settings: AiModelSettings, step: AgentStep): AgentModel {
  const agent = agentNames[step];
  return settings.agents.find(row => row.agent === agent) ?? { agent, primary: null, fallback: null };
}

// Share the exact order between the Settings preview and the worker. An unavailable
// pinned primary must never silently switch models when fallback is turned off.
export function agentRoute(row: AgentModel, defaults: string[], available: Set<string>, automaticFallback: boolean) {
  const advertised = defaults.filter(id => available.has(id));
  const primary = row.primary ?? advertised[0];
  const backup = automaticFallback ? (row.fallback ? [row.fallback] : advertised) : [];
  return [...new Set([primary, ...backup].filter((id): id is string => !!id && available.has(id)))];
}
