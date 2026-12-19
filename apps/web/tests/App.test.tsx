import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Link } from 'react-router-dom';
import { WorkspaceTabs } from '@/layout/WorkspaceTabs';
import { WorkspaceDialog } from '@/components/WorkspaceDialog';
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

  it.each(['manual', 'auto', 'resume'])('keeps one tailoring run across navigation and clears the draft on sign-out (%s)', async mode => {
    const automatic = mode !== 'manual';
    const runKey = 'auto-tailor:1:first:uploaded:template';
    if (mode === 'resume') sessionStorage.setItem(runKey, 'run');
    const path = '/jobs/first/tailor?resume=uploaded';
    window.history.replaceState(null, '', path);
    api.setSession({ accessToken: 'access', user });
    vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'first', title: 'Developer', description: 'Build web pages.' } as api.JobView);
    vi.spyOn(api, 'getDocuments').mockResolvedValue([{
      id: 'uploaded', documentType: 'resume', textExtractionStatus: 'complete', originalFilename: 'resume.docx',
    } as api.DocumentView]);
    const template = { id: 'template', name: 'ATS', htmlTemplate: '<p>{{basics.name}}</p>', cssTemplate: '', ownerId: '1', isDefault: true, isSystem: true, createdAt: '', updatedAt: '' };
    vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
    vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
    const start = vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const poll = vi.spyOn(api, 'getTailorResult').mockImplementation(async () => {
      await pending;
      const resume: api.CanonicalResume = {
        basics: { name: 'Test', summary: 'Result from original run' },
        education: [], certifications: [], skills: [], projects: [], experience: [], languages: [],
      };
      return { runId: 'run', status: 'completed', result: {
        canonicalResume: resume, originalCanonicalResume: resume, htmlPreview: '',
        changes: [], warnings: [], generatedDocumentId: 'draft',
      } };
    });
    const goBack = (destination = path) => act(() => {
      window.history.replaceState(null, '', destination);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    render(<App />);
    const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    const generate = await screen.findByRole('button', { name: mode === 'resume' ? 'Resume AI Auto Tailor' : automatic ? 'AI Auto Tailor' : 'Open resume editor' });
    expect(screen.queryByLabelText('Additional instructions')).toBeNull();
    fireEvent.click(generate);
    await waitFor(() => expect(poll).toHaveBeenCalledWith('run'));
    fireEvent.click(nav.getByRole('link', { name: 'Dashboard' }));
    expect(screen.queryByRole('heading', { name: 'Tailor resume' })).toBeNull();
    goBack('/jobs/first/tailor');
    expect(screen.getByRole('heading', { name: automatic ? 'Preparing AI Auto Tailor…' : 'Opening editor…' })).toBeTruthy();
    fireEvent.click(nav.getByRole('link', { name: 'Dashboard' }));
    await act(async () => { finish(); });
    goBack();
    if (automatic) {
      expect(await screen.findByText('AI Auto Tailor · Review your draft')).toBeTruthy();
      expect(screen.queryByLabelText('Professional summary')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    }
    const summary = await screen.findByDisplayValue('Result from original run');
    fireEvent.change(summary, { target: { value: 'Edited draft' } });
    fireEvent.click(nav.getByRole('link', { name: 'Dashboard' }));
    goBack();
    expect(screen.getByDisplayValue('Edited draft')).toBeTruthy();
    expect(sessionStorage.getItem(runKey)).toBeNull();
    expect(start).toHaveBeenCalledTimes(mode === 'resume' ? 0 : 1);
    if (mode !== 'resume') expect(start).toHaveBeenCalledWith({
      baseResumeId: 'uploaded', jobId: 'first', templateId: 'template', ...(automatic ? { autoTailor: true } : { editorOnly: true }),
    });
    expect(poll).toHaveBeenCalledTimes(1);
    expect(api.getJob).toHaveBeenCalledTimes(1);
    act(() => api.setSession(null));
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByDisplayValue('Edited draft')).toBeNull();
  });

  it('closes hidden modal dialogs and keeps form input across tab switches', () => {
    render(<MemoryRouter initialEntries={['/jobs']}>
      <WorkspaceTabs>
        <Route path="/jobs" element={<WorkspaceDialog titleId="title" onDismiss={() => {}}>
          <h2 id="title">Posting</h2>
          <input aria-label="Notes" />
          <Link to="/documents">Documents</Link>
        </WorkspaceDialog>} />
        <Route path="/documents" element={<Link to="/jobs">Return</Link>} />
      </WorkspaceTabs>
    </MemoryRouter>);
    const dialog = screen.getByRole<HTMLDialogElement>('dialog');
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Remember this' } });
    fireEvent.click(screen.getByRole('link', { name: 'Documents' }));
    expect(dialog.open).toBe(false);
    fireEvent.click(screen.getByRole('link', { name: 'Return' }));
    expect(dialog.open).toBe(true);
    expect(screen.getByDisplayValue('Remember this')).toBeTruthy();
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
