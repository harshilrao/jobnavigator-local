import mongoose from 'mongoose';
import { Setting, type SettingDoc } from './settings.model';
import { SETTING_KEYS, SETTING_DEFAULTS, type SettingKey } from './settings.model';

/** Get a setting value for an account (falls back to global default) */
export async function getSetting(accountId: string | mongoose.Types.ObjectId | null, key: SettingKey): Promise<string> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : new mongoose.Types.ObjectId(accountId ?? '');
  // Try account-specific first
  const accountSetting = await Setting.findOne({ accountId: aid, key }).lean();
  if (accountSetting) return accountSetting.value;
  // Fall back to global default (accountId = null)
  const globalSetting = await Setting.findOne({ accountId: null, key }).lean();
  if (globalSetting) return globalSetting.value;
  // Fall back to hardcoded default
  return SETTING_DEFAULTS[key] ?? '';
}

/** Get multiple settings at once */
export async function getSettings(accountId: string | mongoose.Types.ObjectId | null, keys: SettingKey[]): Promise<Record<SettingKey, string>> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : new mongoose.Types.ObjectId(accountId ?? '');
  const [accountSettings, globalSettings] = await Promise.all([
    Setting.find({ accountId: aid, key: { $in: keys } }).lean(),
    Setting.find({ accountId: null, key: { $in: keys } }).lean(),
  ]);

  const accountMap = new Map(accountSettings.map(s => [s.key, s.value]));
  const globalMap = new Map(globalSettings.map(s => [s.key, s.value]));

  const result: Record<SettingKey, string> = {} as Record<SettingKey, string>;
  for (const key of keys) {
    result[key] = accountMap.get(key) ?? globalMap.get(key) ?? SETTING_DEFAULTS[key] ?? '';
  }
  return result;
}

/** Set a setting value for an account (accountId = null for global) */
export async function setSetting(
  accountId: string | mongoose.Types.ObjectId | null,
  key: SettingKey,
  value: string
): Promise<SettingDoc> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : (accountId ? new mongoose.Types.ObjectId(accountId) : null);
  const setting = await Setting.findOneAndUpdate(
    { accountId: aid, key },
    { $set: { value } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return setting;
}

/** Delete a setting (reverts to global or default) */
export async function deleteSetting(accountId: string | mongoose.Types.ObjectId | null, key: SettingKey): Promise<boolean> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : (accountId ? new mongoose.Types.ObjectId(accountId) : null);
  const result = await Setting.deleteOne({ accountId: aid, key });
  return result.deletedCount > 0;
}

/** Get all settings for an account (including global defaults) */
export async function getAllSettings(accountId: string | mongoose.Types.ObjectId | null): Promise<Record<string, string>> {
  const aid = accountId instanceof mongoose.Types.ObjectId ? accountId : (accountId ? new mongoose.Types.ObjectId(accountId) : null);
  const [accountSettings, globalSettings] = await Promise.all([
    Setting.find({ accountId: aid }).lean(),
    Setting.find({ accountId: null }).lean(),
  ]);

  const accountMap = new Map(accountSettings.map(s => [s.key, s.value]));
  const globalMap = new Map(globalSettings.map(s => [s.key, s.value]));
  const result: Record<string, string> = {};

  // Start with all known defaults
  for (const [key, defaultValue] of Object.entries(SETTING_DEFAULTS)) {
    result[key] = defaultValue;
  }

  // Apply global settings
  for (const [key, value] of globalMap) {
    result[key] = value;
  }
  // Apply account settings (override global)
  for (const [key, value] of accountMap) {
    result[key] = value;
  }

  return result;
}

/** Helper to get the account ID from request context */
export function getAccountIdFromOwner(ownerId: string | mongoose.Types.ObjectId): mongoose.Types.ObjectId {
  return ownerId instanceof mongoose.Types.ObjectId ? ownerId : new mongoose.Types.ObjectId(ownerId);
}

/** Voice preset type */
export interface VoicePreset {
  id: string;
  instruction: string;
}

/** Get cover letter voice presets */
export async function getVoicePresets(accountId: string | mongoose.Types.ObjectId | null): Promise<VoicePreset[]> {
  const raw = await getSetting(accountId, SETTING_KEYS.COVER_LETTER_VOICE_PRESETS);
  try {
    const presets = JSON.parse(raw);
    return Array.isArray(presets) ? presets : [];
  } catch {
    return [];
  }
}

/** Resolve voice instruction for cover letter */
export async function resolveVoiceInstruction(
  accountId: string | mongoose.Types.ObjectId | null,
  voiceId: string | null
): Promise<{ voiceId: string; instruction: string }> {
  const presets = await getVoicePresets(accountId);
  const byId = new Map(presets.map(p => [p.id, p.instruction]));

  if (!voiceId) {
    voiceId = await getSetting(accountId, SETTING_KEYS.COVER_LETTER_DEFAULT_VOICE);
  }

  if (voiceId && byId.has(voiceId)) {
    return { voiceId, instruction: byId.get(voiceId)! };
  }
  if (presets.length > 0) {
    return { voiceId: presets[0].id, instruction: presets[0].instruction };
  }
  return { voiceId: '', instruction: 'Professional, concise, concrete. No corporate filler.' };
}

/** Get default template ID for resumes */
export async function getDefaultResumeTemplateId(accountId: string | mongoose.Types.ObjectId | null): Promise<string> {
  const chosen = await getSetting(accountId, SETTING_KEYS.RESUME_TEMPLATE);
  if (chosen && chosen !== 'last_selected') return chosen;
  return await getSetting(accountId, SETTING_KEYS.RESUME_LAST_TEMPLATE);
}

/** Get default template ID for cover letters */
export async function getDefaultCoverLetterTemplateId(accountId: string | mongoose.Types.ObjectId | null): Promise<string> {
  const chosen = await getSetting(accountId, SETTING_KEYS.COVER_LETTER_TEMPLATE);
  if (chosen && chosen !== 'last_selected') return chosen;
  return await getSetting(accountId, SETTING_KEYS.COVER_LETTER_LAST_TEMPLATE);
}

/** Remember last selected template */
export async function rememberTemplate(accountId: string | mongoose.Types.ObjectId | null, key: 'resume_last_template' | 'cover_letter_last_template', templateId: string): Promise<void> {
  await setSetting(accountId, key as SettingKey, templateId);
}