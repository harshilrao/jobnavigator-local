import {
  agentModelFor, agentSteps, aiModelSettingsSchema, defaultAiModelSettings,
  type AiModelSettings, type AiModelSettingsView,
} from '@jobnavigator/shared';
import { fccClient } from '../ai/fccClient';
import { SETTING_KEYS } from './settings.model';
import { getSetting, setSetting } from './settings.service';

export async function getAiModelSettings(owner: string): Promise<AiModelSettings> {
  const stored = await getSetting(owner, SETTING_KEYS.AI_MODELS);
  if (!stored) return defaultAiModelSettings();
  // Preserve explicit model choices saved before the free-only switch existed.
  return aiModelSettingsSchema.parse({ freeOnly: false, ...JSON.parse(stored) });
}

export async function aiModelSettingsView(owner: string): Promise<AiModelSettingsView> {
  const settings = await getAiModelSettings(owner);
  const routes = (freeOnly: boolean) => Object.fromEntries(
    agentSteps.map(step => [step, fccClient().candidates(step, freeOnly)]),
  ) as AiModelSettingsView['defaults'];
  return { settings, defaults: routes(false), freeDefaults: routes(true) };
}

export async function saveAiModelSettings(owner: string, settings: AiModelSettings) {
  const previous = await getAiModelSettings(owner);
  const changed = new Set<string>();
  for (const step of agentSteps) {
    const current = agentModelFor(previous, step);
    const next = agentModelFor(settings, step);
    for (const key of ['primary', 'fallback'] as const) {
      const id = next[key];
      if (id && id !== current[key]) changed.add(id);
    }
  }
  // Allow clearing stale choices and adjusting limits when the gateway is down.
  if (changed.size) {
    const available = new Set(await fccClient().models(undefined, true));
    if ([...changed].some(id => !available.has(id))) return false;
  }
  await setSetting(owner, SETTING_KEYS.AI_MODELS, JSON.stringify(settings));
  return true;
}
