import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from '@/App';
import * as api from '@/lib/api';

const user = { id: '1', email: 'test@example.com' };

describe('App', () => {
  beforeEach(() => {
    api.setSession(null);
    window.history.replaceState(null, '', '/');
    vi.spyOn(api, 'getJobs').mockResolvedValue({ jobs: [], total: 0, page: 1, limit: 1, totalPages: 0 });
    vi.spyOn(api, 'listApplications').mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem('jn_active_scrape_session');
    vi.restoreAllMocks();
  });

  it('redirects signed-out visitors to sign in', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).toBeNull();
  });

  it('shows the application workflow to signed-in visitors', async () => {
    api.setSession({ accessToken: 'access', user });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Your job search' })).toBeTruthy();
    const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    expect(navigation.getByRole('link', { name: 'Applications' }).getAttribute('href')).toBe('/applications');
    expect(await screen.findByText('No applications yet')).toBeTruthy();
  });

  it('opens More and closes it after selecting another destination', async () => {
    api.setSession({ accessToken: 'access', user });
    vi.spyOn(api, 'listGeneratedDocuments').mockResolvedValue([]);
    render(<App />);
    await screen.findByText('No applications yet');
    const navigation = within(screen.getByRole('navigation', { name: 'Mobile navigation' }));
    expect(navigation.getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(navigation.getByRole('button', { name: 'More' }));
    const menu = screen.getByRole<HTMLDialogElement>('dialog', { name: 'More' });
    expect(menu.open).toBe(true);
    fireEvent.click(within(menu).getByRole('link', { name: 'Tailored documents' }));

    expect(await screen.findByRole('heading', { name: 'Tailored documents' })).toBeTruthy();
    expect(menu.open).toBe(false);
  });

  it('returns to the same job after an expired session requires sign-in', async () => {
    const path = '/applications/example-job?resume=abc';
    window.history.replaceState(null, '', path);
    api.setSession({ accessToken: 'expired', user });
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith('/api/auth/refresh')
        || new Headers(init?.headers).get('Authorization') === 'Bearer expired') {
        return new Response(null, { status: 401 });
      }
      return Response.json({
        jobId: 'example-job', title: 'Software Developer', source: 'manual', documents: [],
      });
    });
    vi.spyOn(api, 'login').mockResolvedValue({ accessToken: 'fresh', user });
    try {
      render(<App />);
      await screen.findByRole('heading', { name: 'Sign in' });
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: user.email } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(await screen.findByRole('heading', { name: 'Software Developer' })).toBeTruthy();
      expect(window.location.pathname + window.location.search).toBe(path);
    } finally {
      globalThis.fetch = nativeFetch;
    }
  });

  it('restores a search that finishes while the Jobs tab is open', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/scrape');
    const session = {
      id: 'search-run', status: 'completed', sources: ['indeed'], locations: [], counts: [],
      totalFetched: 3, totalSaved: 3, totalSkipped: 0, totalFailed: 0, nextOffset: 0, batchLimit: 10,
      cancelRequested: false, startedAt: '', createdAt: '', updatedAt: '',
    } satisfies api.ScrapeSession;
    localStorage.setItem('jn_active_scrape_session', session.id);
    vi.spyOn(api, 'getAdapters').mockResolvedValue({ adapters: [] });
    vi.spyOn(api, 'listScrapeSessions').mockResolvedValue({ sessions: [session] });
    const getSession = vi.spyOn(api, 'getScrapeSession').mockResolvedValue({ ...session, status: 'running' });
    const close = vi.fn();
    vi.spyOn(api, 'scrapeEventStream').mockReturnValue({ close });
    render(<App />);

    expect(await screen.findByText('running')).toBeTruthy();
    const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    fireEvent.click(navigation.getByRole('link', { name: /^Jobs$/ }));
    await screen.findByRole('heading', { name: /^Jobs$/ });
    expect(close).toHaveBeenCalled();
    getSession.mockResolvedValue(session);
    fireEvent.click(navigation.getByRole('link', { name: 'Discover jobs' }));
    expect(await screen.findByText('Session completed. 3 job(s) saved', { exact: false })).toBeTruthy();
    expect(localStorage.getItem('jn_active_scrape_session')).toBe(session.id);
  });

  it('reveals workspace navigation immediately after sign-in', async () => {
    vi.spyOn(api, 'login').mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh', user });
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: user.email } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Your job search' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(api.getAuthToken()).toBe('access');
  });
});
