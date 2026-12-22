import { Router } from 'express';
import { chatgptRouter } from '../ai/chatgpt/routes';
import { z } from 'zod';
import { getSetting, setSetting, deleteSetting, getSettings, getAllSettings, rememberTemplate } from './settings.service';
import { SETTING_KEYS, SETTING_DEFAULTS, type SettingKey } from './settings.model';
import { requireAuth, type AuthenticatedRequest } from '../auth/auth.middleware';
import { aiModelSettingsSchema, maintenanceActions } from '@jobnavigator/shared';
import { FccError } from '../ai/fccClient';
import { aiModelSettingsView, saveAiModelSettings } from './aiModelSettings';
import { applyMaintenance, previewMaintenance } from './maintenance';

const router = Router();
router.use(requireAuth);
router.use('/chatgpt', chatgptRouter);

router.get('/ai-models', async (req: AuthenticatedRequest, res, next) => {
  try {
    res.set('Cache-Control', 'no-store').json(await aiModelSettingsView(req.user!.id));
  } catch (error) { next(error); }
});

router.put('/ai-models', async (req: AuthenticatedRequest, res, next) => {
  const parsed = aiModelSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  try {
    if (!await saveAiModelSettings(req.user!.id, parsed.data)) {
      res.status(409).json({ error: 'A selected model is no longer available. Refresh the list and choose another model.' });
      return;
    }
    res.json(parsed.data);
  } catch (error) {
    if (error instanceof FccError) res.status(503).json({ error: error.message });
    else next(error);
  }
});

router.get('/maintenance/preview', async (req: AuthenticatedRequest, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await previewMaintenance(req.user!.id));
  } catch (error) { next(error); }
});

const maintenanceRequest = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  actions: z.array(z.enum(maintenanceActions)).min(1).max(maintenanceActions.length),
  confirmed: z.literal(true),
}).strict();

router.post('/maintenance/apply', async (req: AuthenticatedRequest, res, next) => {
  const parsed = maintenanceRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: 'Preview and confirm the selected maintenance actions.' });
    return;
  }
  try {
    const result = await applyMaintenance(req.user!.id, parsed.data.revision, parsed.data.actions);
    if (!result) {
      res.status(409).json({ message: 'Records have changed. Preview again before applying changes.' });
      return;
    }
    res.json(result);
  } catch (error) { next(error); }
});

/** Get a single setting */
router.get('/:key', async (req, res) => {
  const { key } = req.params;
  const ownerId = (req as any).user.id;
  if (!Object.values(SETTING_KEYS).includes(key as SettingKey)) {
    return res.status(400).json({ error: 'Unknown setting key' });
  }
  const value = await getSetting(ownerId, key as SettingKey);
  res.json({ key, value });
});

/** Get multiple settings */
router.post('/batch', async (req, res) => {
  const { keys } = req.body as { keys?: string[] };
  const ownerId = (req as any).user.id;
  if (!keys || !Array.isArray(keys)) {
    return res.status(400).json({ error: 'keys array required' });
  }
  const validKeys = keys.filter(k => Object.values(SETTING_KEYS).includes(k as SettingKey)) as SettingKey[];
  const settings = await getSettings(ownerId, validKeys);
  res.json(settings);
});

/** Get all settings for the account */
router.get('/', async (req, res) => {
  const ownerId = (req as any).user.id;
  const settings = await getAllSettings(ownerId);
  res.json(settings);
});

/** Set a setting */
const setSettingSchema = z.object({
  key: z.string().min(1).max(200),
  value: z.string().max(10000),
});

router.post('/', async (req, res) => {
  const parse = setSettingSchema.safeParse(req.body);
  if (!parse.success) {
    return res.status(400).json({ error: parse.error.flatten() });
  }
  const { key, value } = parse.data;
  if (key === SETTING_KEYS.AI_MODELS) {
    return res.status(400).json({ error: 'Use the AI model settings endpoint.' });
  }
  if (!Object.values(SETTING_KEYS).includes(key as SettingKey)) {
    return res.status(400).json({ error: 'Unknown setting key' });
  }
  const ownerId = (req as any).user.id;
  const setting = await setSetting(ownerId, key as SettingKey, value);
  res.status(201).json(setting);
});

/** Delete a setting (reverts to global/default) */
router.delete('/:key', async (req, res) => {
  const { key } = req.params;
  const ownerId = (req as any).user.id;
  if (!Object.values(SETTING_KEYS).includes(key as SettingKey)) {
    return res.status(400).json({ error: 'Unknown setting key' });
  }
  await deleteSetting(ownerId, key as SettingKey);
  res.json({ deleted: true });
});

/** Get default values for all settings */
router.get('/defaults/all', async (_req, res) => {
  res.json(SETTING_DEFAULTS);
});

/** Remember last selected template */
router.post('/remember-template', async (req, res) => {
  const { type, templateId } = req.body as { type: 'resume' | 'cover-letter'; templateId: string };
  if (!type || !templateId) {
    return res.status(400).json({ error: 'type and templateId required' });
  }
  const ownerId = (req as any).user.id;
  const key = type === 'resume' ? 'resume_last_template' : 'cover_letter_last_template';
  await rememberTemplate(ownerId, key, templateId);
  res.json({ remembered: true });
});

export default router;
