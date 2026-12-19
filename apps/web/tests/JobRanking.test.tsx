import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Jobs } from '@/pages/Jobs';
import { Scrape } from '@/pages/Scrape';
import * as api from '@/lib/api';

function job(title: string, atsScore: number | null) {
  return { id: title, title, description: 'Required: HTML', descriptionStatus: 'complete', atsScore,
    provenance: { source: 'indeed' }, location: { city: 'Toronto' }, savedState: 'none' } as api.JobView;
}

function results(jobs: api.JobView[]): api.JobListResult {
  return { jobs, matchCount: jobs.filter(j => (j.atsScore ?? 0) >= 80).length, total: jobs.length,
    page: 1, limit: 10, totalPages: 1 };
}

beforeEach(() => {
  localStorage.clear();
  api.setSession({ accessToken: 'access', user: { id: 'tester', email: 'test@example.com' } });
  vi.spyOn(api, 'getDocuments').mockResolvedValue(['latest', 'older'].map(id => ({
    id, originalFilename: id + '.docx', documentType: 'resume', textExtractionStatus: 'complete',
  } as api.DocumentView)));
  vi.spyOn(api, 'listScrapeSessions').mockResolvedValue({ sessions: [] });
  vi.spyOn(api, 'getJobMatches').mockResolvedValue({ matches: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setSession(null);
  localStorage.clear();
});

it('uses the latest upload, remembers a different base and passes it through to tailoring', async () => {
  const rank = vi.spyOn(api, 'rankJobs').mockImplementation(async (_filter, options) =>
    results([job('Developer', options.resumeId === 'older' ? 95 : 80), ...(options.onlyMatches ? [] : [job('Analyst', null)])]));
  const view = render(<MemoryRouter><Jobs /></MemoryRouter>);
  expect(await screen.findByText('80% ATS')).toBeTruthy();
  expect(await screen.findByText('Unscored')).toBeTruthy();
  expect(rank).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }), expect.objectContaining({ resumeId: 'latest' }));
  fireEvent.change(screen.getByLabelText('Base resume'), { target: { value: 'older' } });
  await screen.findByText('95% ATS');
  fireEvent.change(screen.getByLabelText('Job order'), { target: { value: 'matches' } });
  await waitFor(() => expect(rank).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }),
    expect.objectContaining({ onlyMatches: true, resumeId: 'older' })));
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
  expect(screen.getByRole('link', { name: 'Tailor resume' }).getAttribute('href')).toBe('/jobs/Developer/tailor?resume=older');
  view.unmount();
  render(<MemoryRouter><Jobs /></MemoryRouter>);
  expect(await screen.findByText('95% ATS')).toBeTruthy();
  expect(screen.queryByText('Analyst')).toBeNull();
});

it('reloads the ranked session on a live save without prepending a lower match', async () => {
  localStorage.setItem('jn_active_scrape_session:tester', 'session');
  vi.spyOn(api, 'getAdapters').mockResolvedValue({ adapters: [] });
  vi.spyOn(api, 'getScrapeSession').mockResolvedValue({ id: 'session', status: 'running', totalSaved: 1, counts: [] } as unknown as api.ScrapeSession);
  const stream = vi.spyOn(api, 'scrapeEventStream').mockReturnValue({ close: vi.fn() });
  const rank = vi.spyOn(api, 'rankJobs').mockResolvedValue(results([job('Developer', 90)]));
  render(<MemoryRouter><Scrape /></MemoryRouter>);
  await screen.findByText('90% ATS');
  rank.mockResolvedValue(results([job('Developer', 90), job('Analyst', 40)]));
  act(() => stream.mock.calls[0][1]({ type: 'job_saved', jobId: 'Analyst', timestamp: new Date().toISOString() }));
  await screen.findByText('40% ATS', {}, { timeout: 2500 });
  expect(rank).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sessionId: 'session', resumeId: 'latest' }));
  const table = screen.getByRole('table', { name: 'Live job postings' });
  expect(within(table).getAllByRole('row')[1].textContent).toContain('Developer');
});
