import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it('imports a resume into Profile and saves edits as one profile', async () => {
    api.setSession({ accessToken: 'access', user });
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue(null);
    const importResume = vi.spyOn(api, 'importResumeProfile').mockResolvedValue({
      details: { firstName: 'Morgan', lastName: 'Chen', streetAddress: '', city: 'Toronto', region: 'Ontario', country: 'Canada' },
      resume: {
        basics: { name: 'Morgan Chen', summary: 'Software developer.' },
        skills: [{ name: 'Python' }], experience: [], projects: [], education: [], certifications: [], languages: [],
      },
    });
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementation(async profile => ({ ...profile, ready: true }));
    render(<App />);

    const navigation = within(screen.getByRole('navigation', { name: 'Mobile navigation' }));
    fireEvent.click(navigation.getByRole('link', { name: 'Profile' }));
    const upload = await screen.findByLabelText('Resume file');
    const file = new File(['# Morgan Chen'], 'resume.md', { type: 'text/markdown' });
    fireEvent.change(upload, { target: { files: [file] } });
    await screen.findByText(/Resume imported/);
    expect(importResume).toHaveBeenCalledWith(file);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('First name').value).toBe('Morgan');
    expect(screen.getByLabelText<HTMLSelectElement>('Country').value).toBe('Canada');
    expect(screen.getByLabelText<HTMLSelectElement>('Province or state').value).toBe('Ontario');

    fireEvent.change(screen.getByRole('textbox', { name: 'Technical skills' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit summary' }));
    fireEvent.change(screen.getByLabelText('Professional summary'), { target: { value: 'Builds software.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add role' }));
    const role = within(screen.getByRole('region', { name: 'Work experience' }));
    fireEvent.change(role.getByLabelText('Job title'), { target: { value: 'Developer' } });
    fireEvent.change(role.getByLabelText('Employer'), { target: { value: 'Example Corp' } });
    fireEvent.change(role.getByLabelText('Start date'), { target: { value: '2022-01' } });
    fireEvent.change(role.getByLabelText('End date'), { target: { value: '2024' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Portfolio' } });
    fireEvent.change(screen.getByLabelText('GitHub or project URL'), { target: { value: 'https://github.com/example/portfolio' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText(/Profile saved/);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      resume: expect.objectContaining({
        basics: expect.objectContaining({ summary: 'Builds software.' }), skills: [],
        experience: [expect.objectContaining({ title: 'Developer', company: 'Example Corp', startDate: '2022-01', endDate: '2024' })],
        projects: [expect.objectContaining({ name: 'Portfolio', url: 'https://github.com/example/portfolio' })],
      }),
    }));
  });

  it.each(['Auto categorize', 'Save profile'])('categorizes and saves technical skills through %s', async action => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue({
      details: { firstName: 'Morgan', lastName: 'Chen', streetAddress: '', city: '', region: '', country: '' },
      resume: {
        basics: { name: 'Morgan Chen' }, skills: [{ name: 'Python', level: 'advanced' }],
        experience: [], projects: [], education: [], certifications: [], languages: [],
      },
    });
    const categorize = vi.spyOn(api, 'categorizeProfileSkills').mockResolvedValue({
      skills: [
        { name: 'Python', category: 'Programming Languages' },
        { name: 'PostgreSQL', category: 'Databases and Query Languages' },
      ],
    });
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementation(async profile => profile);
    render(<App />);

    const input = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Technical skills' });
    const notes = 'I wrote scripts using Python and created reports in PostgreSQL.';
    fireEvent.change(input, { target: { value: notes } });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(input.value).toBe('Programming Languages: Python\nDatabases and Query Languages: PostgreSQL'));
    expect(categorize).toHaveBeenCalledWith(notes);
    await screen.findByText(/Profile saved/);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      resume: expect.objectContaining({ skills: [
        { name: 'Python', category: 'Programming Languages', level: 'advanced' },
        { name: 'PostgreSQL', category: 'Databases and Query Languages' },
      ] }),
    }));
  });

  it('explains what is needed before saving and lets Save profile save a valid edit immediately', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue(null);
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementation(async profile => profile);
    render(<App />);

    const firstName = await screen.findByLabelText('First name');
    const saveButton = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.click(saveButton);
    expect(screen.getByRole('alert').textContent).toBe('Enter your first name.');
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(firstName, { target: { value: 'Morgan' } });
    fireEvent.click(saveButton);
    expect(save).toHaveBeenCalledTimes(1);
    await screen.findByText('Profile saved.');
    fireEvent.click(saveButton);
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Profile saved.')).toBeTruthy();
  });

  it('lets Save profile apply an older profile that is not ready for tailoring yet', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue({
      ready: false,
      details: { firstName: 'Morgan', lastName: 'Chen', streetAddress: '', city: '', region: '', country: '' },
      resume: {
        basics: { name: 'Morgan Chen' }, skills: [], experience: [], projects: [],
        education: [], certifications: [], languages: [],
      },
    });
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementation(async profile => ({ ...profile, ready: true }));
    render(<App />);

    const saveButton = await screen.findByRole('button', { name: 'Save profile' });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(saveButton);
    await screen.findByText('Profile saved.');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('debounces profile edits, keeps newer edits during a save, and retries failures', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue(null);
    let finishSave: () => void = () => {};
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementationOnce(profile => new Promise(resolve => {
      finishSave = () => resolve(profile);
    })).mockRejectedValueOnce(new Error('Network unavailable')).mockImplementation(async profile => profile);
    render(<App />);

    const firstName = await screen.findByLabelText<HTMLInputElement>('First name');
    const phone = screen.getByLabelText<HTMLInputElement>('Phone');
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(firstName, { target: { value: 'Morgan' } });
    fireEvent.change(phone, { target: { value: '555-0101' } });
    expect(save).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].resume.basics.phone).toBe('555-0101');

    fireEvent.change(phone, { target: { value: '555-0102' } });
    await act(async () => { finishSave(); });
    expect(phone.value).toBe('555-0102');
    await screen.findByText(/Could not save your profile/);
    expect(save).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    expect(save.mock.calls[2][0].resume.basics.phone).toBe('555-0102');
  });

  it('starts a pending autosave when navigating away from Profile', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue(null);
    const save = vi.spyOn(api, 'saveResumeProfile').mockImplementation(async profile => profile);
    render(<App />);

    fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Morgan' } });
    expect(save).not.toHaveBeenCalled();
    const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    fireEvent.click(navigation.getByRole('link', { name: 'Dashboard' }));
    await screen.findByRole('heading', { name: 'Your job search' });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].details.firstName).toBe('Morgan');
  });

  it('autosaves completed screening answers and removals', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/profile');
    vi.spyOn(api, 'getResumeProfile').mockResolvedValue(null);
    vi.spyOn(api, 'getApplicantProfile').mockResolvedValue(null);
    const save = vi.spyOn(api, 'saveApplicantProfile').mockImplementation(async profile => profile);
    render(<App />);

    const section = (await screen.findByText('Saved screening answers')).closest('details')!;
    await act(async () => { section.open = true; });
    fireEvent.click(await screen.findByRole('button', { name: 'Add screening answer' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Are you available to start in January?' } });
    expect(screen.getByText('Complete each question and answer to save.')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Yes.' } });
    await screen.findByText('Answers saved.');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      qaBank: [{ question: 'Are you available to start in January?', answer: 'Yes.' }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove answer' }));
    await screen.findByText('Answers saved.');
    expect(save).toHaveBeenLastCalledWith({ qaBank: [] });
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

  it('keeps the Jobs list unchanged on tab return and supports manual refresh', async () => {
    api.setSession({ accessToken: 'access', user });
    window.history.replaceState(null, '', '/jobs');
    vi.spyOn(api, 'listScrapeSessions').mockResolvedValue({ sessions: [] });
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const getJobs = vi.mocked(api.getJobs);

    render(<App />);
    const refresh = await screen.findByRole('button', { name: 'Refresh' });
    getJobs.mockClear();

    fireEvent(document, new Event('visibilitychange'));
    expect(getJobs).not.toHaveBeenCalled();

    fireEvent.click(refresh);
    await waitFor(() => expect(getJobs).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Refresh' });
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
