import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { FccError } from '../fccClient';
import { accounts, granted, hostId, update } from './store';
import { exchange, issuer, resource, verifyIdentity } from './session';

const random = () => randomBytes(32).toString('base64url');
const pending = new Map<string, { close: () => void; until: number }>();
const messages = new Map<string, string>();
export const progress = (owner: string) => ({ pending: pending.has(owner), message: messages.get(owner) });
export function cancelSignIn(owner: string) {
  pending.get(owner)?.close();
  messages.delete(owner);
}

export async function startSignIn(owner: string, id?: string) {
  const selected = id ? (await accounts(owner)).profiles.find(p => p.id === id) : undefined;
  if (id && !selected) throw new FccError('Select a saved ChatGPT connection or add a new one.');
  const host = await hostId();
  cancelSignIn(owner);
  const state = random();
  const nonce = random();
  const verifier = random();
  const profileId = id || randomUUID();
  let callback = '';
  let busy = false;
  const attempt = {
    until: Date.now() + 5 * 60000,
    close() {
      clearTimeout(timer);
      server.close();
      if (pending.get(owner) === attempt) pending.delete(owner);
    },
  };
  const active = () => pending.get(owner) === attempt && Date.now() < attempt.until;
  async function authorize(params: URLSearchParams) {
    if (params.has('error')) return 'Sign-in was cancelled or permission was declined.';
    const code = params.get('code');
    const client = params.get('client_id') ?? (selected ? selected.client : undefined);
    if (!code || !client || client === 'dynamic_agent_client' || (selected && client !== selected.client)) {
      return 'Incomplete ChatGPT authorization. Connect again.';
    }
    // Retain the issued registration even if a short-lived code expires.
    if (!selected) await update(owner, data => {
      if (!active() || data.profiles.some(p => p.client === client)) throw new Error('Registration conflict');
      data.profiles.push({ id: profileId, client,
        options: { enabled: true, planFirst: '', compact: true, models: { write: '', verify: '', letter: '' } } });
    });
    const session = await exchange(client, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback });
    const identity = await verifyIdentity(session.identity, client, nonce);
    return update(owner, data => {
      const profile = data.profiles.find(p => p.id === profileId);
      if (!active() || !profile || profile.client !== client || (profile.subject && profile.subject !== identity.subject)) {
        throw new Error('Account changed');
      }
      Object.assign(profile, identity, { session });
      delete profile.paused;
      data.active = profile.id;
      return granted(profile) ? 'ChatGPT connected. Review your model choices in Settings.'
        : 'Signed in without plan permission. Enable plan usage in Settings to use ChatGPT.';
    });
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); }
    catch { res.writeHead(400).end('Invalid sign-in request.'); return; }
    if (!callback || !active() || busy || req.method !== 'GET' || req.headers.host !== new URL(callback).host ||
        url.pathname !== '/auth/callback' || url.searchParams.get('state') !== state) {
      res.writeHead(400).end('Invalid or expired sign-in request.');
      return;
    }
    busy = true;
    const message = await authorize(url.searchParams).catch(() => 'Could not verify ChatGPT sign-in. Try connecting again from Settings.');
    if (active()) messages.set(owner, message);
    res.end(message + '\nYou can close this tab and return to JobNavigator.');
    attempt.close();
  });
  const timer = setTimeout(() => {
    messages.set(owner, 'Sign-in expired. You can start again.');
    attempt.close();
  }, 5 * 60000);
  timer.unref();
  pending.set(owner, attempt);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Callback unavailable');
    callback = 'http://127.0.0.1:' + address.port + '/auth/callback';
    const url = new URL(issuer + '/api/accounts/authorize');
    url.search = new URLSearchParams({
      client_id: selected ? selected.client : 'dynamic_agent_client',
      ...(selected ? (selected.session && !granted(selected) ? { prompt: 'consent' } : {}) : { agent_name_hint: 'JobNavigator' }),
      ext_agent_host_id: host, resource, response_type: 'code', redirect_uri: callback, state, nonce,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    return url.href;
  } catch (error) {
    attempt.close();
    throw error;
  }
}
