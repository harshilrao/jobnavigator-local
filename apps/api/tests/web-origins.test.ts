import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';

const configuredOrigin = 'https://frontend.example.test';
const localOrigin = 'http://localhost:5173';
const otherOrigin = 'http://localhost:9999';

afterEach(() => vi.unstubAllEnvs());

it.each(['development', 'production'] as const)(
  'uses the same browser origins for CORS and refresh cookies in %s',
  async (environment) => {
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('WEB_ORIGIN', configuredOrigin);

    const server = http.createServer(createApp());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const authURL = `http://127.0.0.1:${port}/api/auth`;

    try {
      for (const origin of [configuredOrigin, localOrigin, otherOrigin]) {
        const allowed = origin === configuredOrigin || (environment === 'development' && origin === localOrigin);

        for (const route of ['login', 'register']) {
          const preflight = await fetch(`${authURL}/${route}`, {
            method: 'OPTIONS',
            headers: {
              Origin: origin,
              'Access-Control-Request-Method': 'POST',
              'Access-Control-Request-Headers': 'content-type',
            },
          });
          expect(preflight.status).toBe(204);
          expect(preflight.headers.get('access-control-allow-origin')).toBe(allowed ? origin : null);
          if (allowed) expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
        }

        const logout = await fetch(`${authURL}/logout`, { method: 'POST', headers: { Origin: origin } });
        expect(logout.status).toBe(200);
        const cookie = logout.headers.get('set-cookie');
        if (allowed) expect(cookie).toMatch(/^jn_refresh=;/);
        else expect(cookie).toBeNull();
        await logout.body?.cancel();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
