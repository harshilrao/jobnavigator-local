import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApplicationAutopilot } from '@/pages/ApplicationAutopilot';
import { Applications } from '@/pages/Applications';
import type { ApplicationRunView } from '@jobnavigator/shared';
import { Jobs } from '@/pages/Jobs';
import { Scrape } from '@/pages/Scrape';
import { Settings } from '@/pages/Settings';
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
  vi.spyOn(api, 'getJobMatch').mockResolvedValue({ match: null });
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
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Delete all/i })).toBeNull();
  expect(await screen.findByText('Unscored')).toBeTruthy();
  expect(rank).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }), expect.objectContaining({ resumeId: 'latest' }));
  fireEvent.change(screen.getByLabelText('Base resume'), { target: { value: 'older' } });
  await screen.findByText('95% ATS');
  fireEvent.change(screen.getByLabelText('Job order'), { target: { value: 'matches' } });
  await waitFor(() => expect(rank).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }),
    expect.objectContaining({ onlyMatches: true, resumeId: 'older' })));
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
  expect(screen.getByRole('link', { name: 'Tailor resume' }).getAttribute('href')).toBe('/jobs/Developer/tailor?resume=older');
  expect(screen.getByRole('link', { name: 'Create cover letter' }).getAttribute('href')).toBe('/jobs/Developer/cover-letter?resume=older');
  view.unmount();
  render(<MemoryRouter><Jobs /></MemoryRouter>);
  expect(await screen.findByText('95% ATS')).toBeTruthy();
  expect(screen.queryByText('Analyst')).toBeNull();
});

it('opens FCC progress directly from the job row for the selected resume', async () => {
  vi.spyOn(api, 'rankJobs').mockResolvedValue(results([job('Developer', 68)]));
  const run: ApplicationRunView = {
    id: 'run', jobId: 'Developer', resumeId: 'older', title: 'Developer', fcc: true,
    assisted: false, status: 'running', step: 'optimize', revision: 5, updatedAt: new Date().toISOString(),
    events: [], message: 'Reviewing keywords.', agents: {
      models: { analyze: 'example/one', keywords: 'example/two', write: 'example/three' },
      requirements: ['Required: HTML'], keywords: ['HTML'], edits: { write: { accepted: 1, rejected: 2 } },
    },
  };
  const start = vi.spyOn(api, 'startApplicationRun').mockResolvedValue(run);
  vi.spyOn(api, 'getApplicationRun').mockResolvedValue(run);
  render(<MemoryRouter initialEntries={['/jobs']}><Routes>
    <Route path="/jobs" element={<Jobs />} />
    <Route path="/applications/runs/:runId" element={<ApplicationAutopilot />} />
  </Routes></MemoryRouter>);
  await screen.findByRole('button', { name: 'Autopilot' });
  fireEvent.change(screen.getByLabelText('Base resume'), { target: { value: 'older' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Autopilot' }));
  const progress = await screen.findByLabelText('FCC agents');
  expect(start).toHaveBeenCalledWith('Developer', 'older', true);
  expect(start).toHaveBeenCalledTimes(1);
  expect(within(progress).getAllByRole('listitem')).toHaveLength(6);
  expect(within(progress).getByText('ATS optimizer').parentElement?.getAttribute('aria-current')).toBe('step');
  expect(within(progress).getByText('1 accepted · 2 declined')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('passes the selected source into one review, collects answers and opens the handoff', async () => {
  vi.spyOn(api, 'rankJobs').mockResolvedValue(results([job('Developer', 68)]));
  const run: ApplicationRunView = {
    id: 'run', jobId: 'Developer', resumeId: 'older', title: 'Developer', company: 'Example',
    assisted: false, destination: 'https://example.invalid/jobs/1', status: 'review', step: 'review', revision: 8,
    updatedAt: new Date().toISOString(), events: [], message: 'Check the documents.',
    review: { contact: { name: 'Morgan Chen' }, changes: [], warnings: [], additional: '',
      summary: 'Developer', useOriginal: false, resumeHtml: 'Candidate', letterHtml: 'Letter',
      questions: [{ question: 'Do you require sponsorship?', answer: '' }] },
  };
  const start = vi.spyOn(api, 'startApplicationRun').mockResolvedValue(run);
  vi.spyOn(api, 'getApplicantProfile').mockResolvedValue({ qaBank: [{ question: 'Do you require sponsorship?', answer: 'No' }] });
  const ready: api.ApplicationView = { jobId: run.jobId, title: 'Developer', source: 'indeed', url: run.destination,
    status: 'ready_for_review', resumeId: 'approved', updatedAt: run.updatedAt, timeline: [], answers: 'Do you require sponsorship?\nNo' };
  vi.spyOn(api, 'getApplicationWorkspace').mockResolvedValue({
    title: ready.title, source: ready.source, jobId: ready.jobId, url: ready.url, application: ready,
    documents: [{ id: 'approved', type: 'resume', fileName: 'resume.docx', updatedAt: run.updatedAt }],
  });
  const download = vi.spyOn(api, 'downloadApplicationFile').mockResolvedValue();
  const unconfirmed = vi.spyOn(api, 'recordUnconfirmedAttempt').mockResolvedValue({ ...ready, status: 'unconfirmed' });
  const status = vi.spyOn(api, 'recordApplicationStatus').mockResolvedValue({ ...ready, status: 'applied' });
  vi.spyOn(api, 'getApplicationRun').mockResolvedValueOnce(run).mockResolvedValue({ ...run, status: 'ready', step: 'handoff', review: undefined });
  const send = vi.spyOn(api, 'controlApplicationRun').mockResolvedValue({ ...run, status: 'finalizing', review: undefined });
  render(<MemoryRouter initialEntries={['/jobs']}><Routes>
    <Route path="/jobs" element={<Jobs />} />
    <Route path="/applications/runs/:runId" element={<ApplicationAutopilot />} />
    <Route path="/applications/:jobId" element={<Applications />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
  fireEvent.change(screen.getByLabelText('Resume for job ranking and report'), { target: { value: 'older' } });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare application' }));
  await screen.findByTitle('Resume preview');
  expect(start).toHaveBeenCalledWith('Developer', 'older');
  expect(start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cover letter' }));
  expect(screen.getByTitle('Cover letter preview').getAttribute('sandbox')).toBe('');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve and export PDF' }).disabled).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: 'Use saved answer' }));
  expect(screen.getByLabelText<HTMLTextAreaElement>('Do you require sponsorship?').value).toBe('No');
  fireEvent.change(screen.getByLabelText('File format'), { target: { value: 'docx' } });
  fireEvent.click(screen.getByLabelText('Include cover letter'));
  fireEvent.click(screen.getByRole('button', { name: 'Approve and export DOCX' }));
  expect(send).toHaveBeenCalledWith('run', { action: 'approve', revision: 8,
    answers: ['No'], additional: '', includeLetter: false, format: 'docx' });
  expect(await screen.findByText('Finish your application')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Download resume · DOCX' }));
  expect(download).toHaveBeenCalledWith(run.jobId, 'approved', 'resume.docx');
  expect(screen.getByRole('link', { name: 'Open employer site ↗' }).getAttribute('href')).toBe(run.destination);
  fireEvent.click(screen.getByRole('button', { name: 'I submitted but have no confirmation' }));
  expect(unconfirmed).toHaveBeenCalledWith(run.jobId);
  expect(await screen.findByText(/Check for a receipt/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Application outcome'), { target: { value: 'applied' } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save update' }).disabled).toBe(true);
  expect(status).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('I confirmed that my application was submitted.'));
  fireEvent.click(screen.getByRole('button', { name: 'Save update' }));
  await waitFor(() => expect(status).toHaveBeenCalledWith(run.jobId, 'applied', true));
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

it('opens the score breakdown, keeps preferred terms separate and scopes reports to the selected resume', async () => {
  vi.spyOn(api, 'rankJobs').mockResolvedValue(results([{ ...job('Developer', 72), derivedSkills: ['Apex'], derivedExperienceYears: '3+ years' }]));
  vi.mocked(api.getJobMatch).mockResolvedValue({ match: {
    score: 72, earned: 54, total: 75,
    parts: [{ label: 'Core skills and duties', weight: 30, fraction: 0.5, gaps: ['Flow'] }],
    keywords: [
      { keyword: 'Apex', terms: ['Apex'], category: 'required', matched: 'Apex', applied: true, summary: true, uploadOnly: false },
      { keyword: 'Flow', terms: ['Flow'], category: 'required', matched: undefined, applied: false, summary: false, uploadOnly: false },
      { keyword: 'DevOps', terms: ['DevOps'], category: 'core', matched: 'DevOps', applied: false, summary: false, uploadOnly: true },
      { keyword: 'Git or Gearset', terms: ['Git', 'Gearset'], category: 'preferred', matched: undefined, applied: false, summary: false, uploadOnly: false },
    ],
  }, quality: { score: 100, parts: [], earned: 15, total: 15 },
    evidence: { fitSummary: 'Quotes from the selected upload.', relevantKeywords: ['Apex'], matchScore: 72,
      requiredSkills: [{ skill: 'Apex', requirement: 'required', status: 'met',
        jdEvidence: 'Strong Apex skills', resumeEvidence: 'Built Apex triggers.' }],
      cautions: [], suggestedImprovements: [], rubric: '' } });
  const report: api.MatchReportView = {
    id: 'report', jobId: 'Developer', resumeId: 'older', status: 'complete', matchScore: 72,
    provider: 'ollama', model: 'test', generatedAt: new Date().toISOString(),
    matchReport: { fitSummary: 'Evidence from older upload.', requiredSkills: [], relevantKeywords: [], matchScore: 72,
      cautions: [], suggestedImprovements: [], rubric: '' },
  };
  vi.mocked(api.getJobMatches).mockResolvedValue({ matches: [report] });
  const review = vi.spyOn(api, 'scoreJob').mockRejectedValueOnce(new Error('Ollama unavailable')).mockResolvedValue({
    ...report, resumeId: 'latest', matchReport: { ...report.matchReport, fitSummary: 'Evidence from latest upload.' },
  });
  render(<MemoryRouter><Jobs /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /72% ATS, view keywords/ }));
  await screen.findByText('Git or Gearset');
  expect(screen.getByText('Apex')).toBeTruthy();
  expect(screen.getByText('DevOps · upload only')).toBeTruthy();
  expect(screen.queryByText('Skills mentioned')).toBeNull();
  expect(screen.getByText('Resume quality 100%')).toBeTruthy();
  fireEvent.click(screen.getByText('Posting details'));
  expect(screen.getByText('3+ years')).toBeTruthy();
  expect(screen.queryByText('Evidence from older upload.')).toBeNull();
  fireEvent.click(screen.getByText('How the score is calculated'));
  expect(screen.getByText('15 / 30')).toBeTruthy();
  fireEvent.click(screen.getByText('View matching evidence'));
  fireEvent.click(screen.getByText(/Apex · Required · In experience/));
  expect(screen.getByText(/Built Apex triggers/)).toBeTruthy();
  expect(review).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Review evidence with Ollama' }));
  await screen.findByText('Ollama unavailable');
  expect(screen.getByText(/Built Apex triggers/)).toBeTruthy();
  expect(screen.getByText('Below 80% filter')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Review evidence with Ollama' }));
  await screen.findByText('Evidence from latest upload.');
  expect(review).toHaveBeenCalledWith('Developer', { resumeId: 'latest', provider: 'ollama' });
  fireEvent.change(screen.getByLabelText('Resume for job ranking and report'), { target: { value: 'older' } });
  await screen.findByText('Evidence from older upload.');
  expect(api.getJobMatch).toHaveBeenLastCalledWith('Developer', 'older');
  expect(screen.queryByText('Evidence from latest upload.')).toBeNull();
  fireEvent.change(screen.getByLabelText('Resume for job ranking and report'), { target: { value: 'persona' } });
  await screen.findByText('Quotes from the selected upload.');
  expect(api.getJobMatch).toHaveBeenLastCalledWith('Developer', 'persona');
  expect(screen.queryByRole('link', { name: 'Create cover letter' })).toBeNull();
  expect(screen.queryByText('Review evidence with Ollama')).toBeNull();
});

it('asks for confirmation for all account postings in Settings and respects cancellation', async () => {
  vi.spyOn(api, 'getProviders').mockResolvedValue({ providers: [] });
  vi.spyOn(api, 'getJobs').mockResolvedValue({ ...results([]), total: 25 });
  const remove = vi.spyOn(api, 'deleteAllJobs').mockResolvedValue({ deleted: 25 });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<Settings user={{ id: 'tester', email: 'test@example.com' }} theme="system" setTheme={vi.fn()} />);
  const button = screen.getByRole('button', { name: 'Delete all jobs' });
  fireEvent.click(button);
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/25.*notes.*match reports.*generated documents/)));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText('Deleted 25 job postings.');
  expect(remove).toHaveBeenCalledTimes(1);
});
