import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { firstAstraModel, usesPlanFirst, planOptions, planRoles, type PlanView } from '@jobnavigator/shared';
import type { AuthenticatedRequest } from '../../auth/auth.middleware';
import { FccError } from '../fccClient';
import { accounts, current, granted, update } from './store';
import { disconnect } from './session';
import { cancelSignIn, progress, startSignIn } from './signIn';
import { planModels } from './inference';

export const chatgptRouter = Router();
const id = z.string().uuid();
const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), id: id.optional() }).strict(),
  z.object({ action: z.literal('disconnect'), id }).strict(),
  z.object({ action: z.literal('select'), id }).strict(),
  z.object({ action: z.literal('resume'), id }).strict(),
  z.object({ action: z.literal('welcome'), id }).strict(),
  z.object({ action: z.literal('save'), id, options: planOptions }).strict(),
]);

async function view(owner: string): Promise<PlanView> {
  const data = await accounts(owner);
  const p = current(data);
  return { ...progress(owner), active: p?.id, options: p?.options,
    paused: typeof p?.paused === 'string' ? p.paused : p?.paused?.message,
    welcome: granted(p) && !data.welcomed,
    accounts: data.profiles.map(item => ({
      id: item.id, label: (item.email || 'ChatGPT') + ' · ' + item.id.slice(0, 6),
      connected: !!item.session, granted: granted(item),
    })),
  };
}

function endpoint(fn: (owner: string, req: AuthenticatedRequest) => Promise<unknown>): RequestHandler {
  return async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.headers.authorization?.startsWith('Bearer ')) {
      res.status(403).json({ error: 'Sign in to JobNavigator first.' });
      return;
    }
    try { res.json(await fn(req.user!.id, req)); }
    catch (error) {
      res.status(error instanceof FccError ? 409 : 503).json({
        error: error instanceof FccError ? error.message : 'ChatGPT connection unavailable. Check local storage and network access.',
      });
    }
  };
}

chatgptRouter.get('/', endpoint(view));
chatgptRouter.get('/models', endpoint(async (owner, req) => {
  const p = current(await accounts(owner));
  if (!p || !granted(p) || p.id !== req.query.id) throw new FccError('Select a connected account with plan usage enabled.');
  return planModels(owner, p.id);
}));
chatgptRouter.post('/', endpoint(async (owner, req) => {
  const parsed = actions.safeParse(req.body);
  if (!parsed.success) throw new FccError('Check your ChatGPT settings.');
  const action = parsed.data;
  if (action.action === 'start') return { url: await startSignIn(owner, action.id) };
  if (action.action === 'disconnect') {
    cancelSignIn(owner);
    const revoked = await disconnect(owner, action.id);
    return { ...await view(owner), message: revoked ? 'Signed out of ChatGPT.'
      : 'Signed out locally. Remote revocation could not be confirmed. Disconnect JobNavigator in ChatGPT Settings.' };
  }
  if (action.action === 'select') cancelSignIn(owner);
  if (action.action === 'save' && action.options.enabled &&
      (usesPlanFirst(action.options) || planRoles.some(role => action.options.models[role]))) {
    const available = await planModels(owner, action.id);
    if (action.options.astraFirst && action.options.planFirst != null) throw new FccError('Choose one routing policy.');
    if (action.options.planFirst != null) {
      if (!available.length || (action.options.planFirst && !available.some(m => m.slug === action.options.planFirst))) {
        throw new FccError('Choose an available ChatGPT model.');
      }
    } else if (action.options.astraFirst) {
      if (!firstAstraModel(available)) throw new FccError('ChatGPT does not list an Astra model for this account.');
    } else if (planRoles.some(role => action.options.models[role] && !available.some(m => m.slug === action.options.models[role]))) {
      throw new FccError('Refresh models and choose a model available to this account.');
    }
  }
  await update(owner, data => {
    const p = data.profiles.find(profile => profile.id === action.id);
    if (!p?.session || (action.action !== 'select' && data.active !== p.id)) throw new FccError('Select a connected account.');
    if (action.action === 'select') data.active = p.id;
    if (action.action === 'welcome') data.welcomed = true;
    if (action.action === 'resume') delete p.paused;
    if (action.action === 'save') {
      if (action.options.enabled && !granted(p)) throw new FccError('Authorize ChatGPT plan usage first.');
      p.options = action.options;
    }
  });
  return { ...await view(owner), message: action.action === 'save' ? 'ChatGPT preferences saved.' : undefined };
}));
