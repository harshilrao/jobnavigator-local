import { agentModelFor, agentSteps, isFreeFccModel, type AgentStep, type AiModelSettings } from '@jobnavigator/shared';

// The preset matches model families against live IDs. Provider-specific IDs stay
// intact so two gateways hosting the same model remain separate choices.
const families = {
  llama: { label: 'Llama 3.3 70B', match: /llama-?3\.3-70b(?:-versatile)?$/i },
  qwen: { label: 'Qwen 3.5 4B (Local)', match: /^ollama\/qwen3\.5:4b$/i },
  nemotron: { label: 'Nemotron 3 Ultra 550B', match: /nemotron-3-ultra-550b(?:-a55b)?$/i },
  kimi: { label: 'Kimi K3', match: /kimi-k3$/i },
  deepseek: { label: 'DeepSeek V4 Flash', match: /deepseek-v4-flash$/i },
  glm: { label: 'Z.ai GLM 5.3', match: /^open_router\/z-ai\/glm-5\.3$/i },
  intellect: { label: 'Prime Intellect INTELLECT-4', match: /^open_router\/prime-intellect\/intellect-4$/i },
  flint: { label: 'Recursive Flint 1.1', match: /^open_router\/recursive\/flint-v1\.1$/i },
};
type Family = keyof typeof families;
const suggested: Partial<Record<AgentStep, [Family, Family]>> = {
  analyze: ['llama', 'qwen'],
  write: ['nemotron', 'kimi'],
  optimize: ['llama', 'deepseek'],
  humanize: ['kimi', 'nemotron'],
  verify: ['deepseek', 'nemotron'],
  letter: ['nemotron', 'kimi'],
};

const matches = (id: string, family: Family) => families[family].match.test(id.replace(/[:-]free$/i, ''));

export function modelLabel(id: string) {
  const family = (Object.keys(families) as Family[]).find(key => matches(id, key));
  const display = family ? families[family].label : id.split('/').at(-1);
  const name = isFreeFccModel(id) && !id.startsWith('ollama/') && !display?.endsWith('free')
    ? display + ' (Free)' : display;
  return id.includes('/') ? name + ' · ' + id.split('/')[0] : id;
}

export function suggestedSettings(settings: AiModelSettings, models: string[]) {
  const missing = new Set<string>();
  function find(family: Family, preferredProvider?: string) {
    const candidates = models.filter(id => matches(id, family));
    const id = candidates.find(id => id.startsWith(preferredProvider + '/'))
      ?? candidates.find(id => /[:-]free$/i.test(id)) ?? candidates[0];
    if (!id) missing.add(families[family].label);
    return id ?? null;
  }
  const agents = agentSteps.map(step => {
    const row = agentModelFor(settings, step);
    const pair = suggested[step];
    if (!pair) return row;
    const primary = find(pair[0], step === 'humanize' ? 'nararoute' : step === 'verify' ? 'orcarouter' : undefined);
    const fallback = find(pair[1], step === 'optimize' ? 'zenmux' : 'tokenrouter');
    return { agent: row.agent, primary, fallback };
  });
  return { settings: { ...settings, agents, automaticFallback: true, maxReviewAttempts: 2 }, missing: [...missing] };
}
