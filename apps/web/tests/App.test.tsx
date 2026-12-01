import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '@/App';
import * as api from '@/lib/api';

const user = { id: '1', email: 'test@example.com' };

describe('App', () => {
  beforeEach(() => {
    api.setAuthToken(null);
    api.setCurrentUser(null);
    window.history.replaceState(null, '', '/');
    vi.spyOn(api, 'getJobs').mockResolvedValue({ jobs: [], total: 0, page: 1, limit: 1, totalPages: 0 });
    vi.spyOn(api, 'listApplications').mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('redirects signed-out visitors to sign in', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  });

  it('shows the application workflow to signed-in visitors', async () => {
    api.setCurrentUser(user);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Your job search' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Applications' }).getAttribute('href')).toBe('/applications');
    expect(await screen.findByText('No applications yet')).toBeTruthy();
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
