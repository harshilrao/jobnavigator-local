import { createPublicKey, type JsonWebKey } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { FccError } from '../fccClient';
import { accounts, current, granted, update, type Session } from './store';

export const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
const reconnect = 'Reconnect ChatGPT in Settings to renew access.';
const tokens = z.object({
  access_token: z.string().min(1), token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().positive(), refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(), id_token: z.string().optional(),
});
class InvalidGrant extends FccError {}

export async function exchange(client: string, grant: Record<string, string>, old?: Session): Promise<Session> {
  const res = await fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
    body: new URLSearchParams({ ...grant, resource, client_id: client }),
  });
  const body = await res.json();
  if (!res.ok) {
    if (['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
      'refresh_token_invalidated', 'refresh_token_reused'].includes(body?.error)) throw new InvalidGrant(reconnect);
    throw new FccError('ChatGPT authorization failed. Try connecting again in Settings.');
  }
  const result = tokens.parse(body);
  return {
    access: result.access_token, refresh: result.refresh_token ?? old?.refresh,
    identity: result.id_token ?? old?.identity ?? '',
    expires: Date.now() + result.expires_in * 1000,
    scopes: result.scope?.split(/\s+/) ?? old?.scopes ?? [],
  };
}

export async function verifyIdentity(token: string, client: string, nonce: string) {
  const kid = jwt.decode(token, { complete: true })?.header.kid;
  if (!kid) throw new Error('Missing signing key');
  const res = await fetch(issuer + '/.well-known/jwks.json', { signal: AbortSignal.timeout(10000), redirect: 'error' });
  const key = (await res.json()).keys.find((item: JsonWebKey & { kid: string }) => item.kid === kid &&
    item.kty === 'RSA' && (!item.use || item.use === 'sig'));
  if (!key) throw new Error('Invalid signing key');
  const claims = jwt.verify(token, createPublicKey({ key, format: 'jwk' }), {
    algorithms: ['RS256'], audience: client, issuer, nonce,
  });
  if (typeof claims === 'string' || !claims.exp || !claims.sub || (claims.azp && claims.azp !== client)) {
    throw new Error('Invalid identity');
  }
  return { subject: claims.sub, email: typeof claims.email === 'string' ? claims.email : undefined };
}

export async function accessToken(owner: string, id: string) {
  const profile = current(await accounts(owner));
  if (profile?.id !== id || !profile.session || !granted(profile)) throw new FccError(reconnect);
  if (profile.session.expires > Date.now() + 60000) return profile.session.access;
  const access = await update(owner, async data => {
    const p = current(data);
    if (p?.id !== id || !granted(p) || !p.session) return;
    if (p.session.expires > Date.now() + 60000) return p.session.access;
    if (p.session.refresh) {
      try {
        p.session = await exchange(p.client, { grant_type: 'refresh_token', refresh_token: p.session.refresh }, p.session);
        return granted(p) ? p.session.access : undefined;
      } catch (error) {
        if (!(error instanceof InvalidGrant)) throw error;
      }
    }
    delete p.session;
  });
  if (!access) throw new FccError(reconnect);
  return access;
}

async function revoke(client: string, token: string) {
  const discovery = await fetch(issuer + '/.well-known/openid-configuration', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const config = await discovery.json();
  const url = new URL(config.revocation_endpoint);
  if (url.origin !== issuer || config.issuer !== issuer) return false;
  const result = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({ token, client_id: client, token_type_hint: 'refresh_token' }),
  });
  return result.status === 200;
}

export async function disconnect(owner: string, id: string) {
  const session = await update(owner, data => {
    const p = data.profiles.find(item => item.id === id);
    if (!p) throw new FccError('Unknown ChatGPT account.');
    const result = { token: p.session?.refresh, client: p.client };
    delete p.session;
    delete p.paused;
    if (data.active === id) delete data.active;
    return result;
  });
  if (!session.token) return true;
  if (await revoke(session.client, session.token).catch(() => false)) return true;
  await delay(750);
  return revoke(session.client, session.token).catch(() => false);
}
