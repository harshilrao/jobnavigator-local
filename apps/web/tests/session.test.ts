import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthToken, getCurrentUser, getJobs, getResumeProfile, listApplications, logout, setSession } from '@/lib/api';

const user = { id: '42', email: 'test@example.invalid' };
const expired = { accessToken: 'expired', user };
const renewed = { accessToken: 'renewed', user };

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  setSession(expired);
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  setSession(null);
  // Preserve browser storage installed by the shared test setup.
  vi.stubGlobal('fetch', nativeFetch);
});

const nativeFetch = globalThis.fetch;

describe('Browser session', () => {
  it('shares one refresh across concurrent 401 responses and retries each request', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/auth/refresh')) {
        expect(init?.credentials).toBe('include');
        return Response.json(renewed);
      }
      const authorization = new Headers(init?.headers).get('Authorization');
      if (authorization === 'Bearer expired') return new Response(null, { status: 401 });
      expect(authorization).toBe('Bearer renewed');
      return Response.json([]);
    });

    await Promise.all([getJobs({ sort: 'createdAt', page: 1, limit: 20, order: 'desc' }), listApplications()]);
    expect(getAuthToken()).toBe('renewed');
    expect(localStorage.getItem('jn_token')).toBe('renewed');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/auth/refresh'))).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('clears obsolete sessions when the refresh cookie has expired', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 401 }));

    await expect(listApplications()).rejects.toThrow('API 401');
    expect(getCurrentUser()).toBeNull();
    expect(getAuthToken()).toBeNull();
    expect(localStorage.getItem('jn_user')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a profile read when the API is temporarily unavailable', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json(null));

    await expect(getResumeProfile()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toBe('/api/persona/resume-profile');
      expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer expired');
      expect(options?.method).toBeUndefined();
    }
  });

  it('cannot revive a signed-out session with a late refresh response', async () => {
    let respond: (response: Response) => void = () => {};
    const pending = new Promise<Response>(resolve => { respond = resolve; });
    fetchMock.mockImplementation(async input => {
      if (String(input).endsWith('/api/auth/refresh')) return pending;
      if (String(input).endsWith('/api/auth/logout')) return Response.json({ ok: true });
      return new Response(null, { status: 401 });
    });

    const request = listApplications();
    const rejected = expect(request).rejects.toThrow('API 401');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const signedOut = logout();
    respond(Response.json(renewed));
    await signedOut;
    await rejected;

    expect(getAuthToken()).toBeNull();
    expect(getCurrentUser()).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url), window.location.href).pathname))
      .toEqual(['/api/applications', '/api/auth/refresh', '/api/auth/logout']);
  });
});
