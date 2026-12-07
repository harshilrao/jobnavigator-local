import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { WorkspaceDialog } from '@/components/WorkspaceDialog';
import { WorkspaceIcon } from '@/layout/WorkspaceIcon';
import { lastTailorPath } from '@/lib/tailorWorkspace';
import {
  getJobs,
  addJob,
  getJob,
  saveJobDescription,
  retryLinkedInDescription,
  deleteJob,
  deleteAllJobs,
  updateUserJob,
  listScrapeSessions,
  runScrapeSession,
  getScrapeSession,
  getDocuments,
  scoreJob,
  getJobMatches,
  getCurrentUser,
  scrapeEventStream,
  listScrapeSessions as listScrapeSessionsApi,
  type JobView,
  type JobFilter,
  type MatchReportView,
  type DocumentView,
  type AIProviderId,
  type ScrapeEvent,
  type ScrapeSession,
  type StreamController,
} from '@/lib/api';

interface MatchReportContent {
  fitSummary?: string;
  requiredSkills?: Array<{
    skill: string;
    requirement: 'required' | 'preferred';
    jdEvidence: string;
    resumeEvidence: string;
    status: 'met' | 'partial' | 'missing' | 'unknown';
  }>;
  relevantKeywords?: string[];
  cautions?: string[];
  suggestedImprovements?: string[];
  matchScore?: number;
  rubric?: string;
}

export interface User {
  id: string;
  email: string;
}

const DEFAULT_LIMIT = 10;

export function Jobs() {
  const user = getCurrentUser();
  const { jobId } = useParams();
  const navigate = useNavigate();
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const [descriptionError, setDescriptionError] = useState('');
  const [savingDescription, setSavingDescription] = useState(false);
  const [retryingDescription, setRetryingDescription] = useState(false);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<JobFilter>({ page: 1, limit: DEFAULT_LIMIT, sort: 'createdAt', order: 'desc' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [newJobsCount, setNewJobsCount] = useState(0);

  // SSE for real-time job_saved events
  const activeSessionId = useRef<string | null>(null);
  const streamRef = useRef<StreamController | null>(null);

  // Job detail modal
  const [selectedJob, setSelectedJob] = useState<JobView | null>(null);
  const [postingError, setPostingError] = useState('');
  const [retryClock, setRetryClock] = useState(Date.now);
  const descriptionRetryAt = selectedJob?.descriptionRetryAt;
  const retryDate = descriptionRetryAt ? new Date(descriptionRetryAt) : undefined;
  const coolingDown = retryDate !== undefined && retryDate.getTime() > retryClock;
  const linkedinPosting = selectedJob?.provenance.source === 'linkedin'
    ? (selectedJob.provenance.originalUrl ?? selectedJob.provenance.canonicalUrl)
    : undefined;
  const [resumes, setResumes] = useState<DocumentView[]>([]);
  const [selectedResumeId, setSelectedResumeId] = useState<string>('');
  const [resumesLoading, setResumesLoading] = useState(false);
  const [scoring, setScoring] = useState<Record<string, boolean>>({});
  const [matches, setMatches] = useState<MatchReportView[]>([]);
  const [scoreError, setScoreError] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!descriptionRetryAt) return;
    const expires = Date.parse(descriptionRetryAt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const now = Date.now();
      setRetryClock(now);
      if (expires > now) timer = setTimeout(tick, Math.min(expires - now, 2_147_483_647));
    };
    tick();
    return () => clearTimeout(timer);
  }, [descriptionRetryAt]);

  const clearPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const clearStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    activeSessionId.current = null;
  }, []);

  const fetchJobsInternal = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await getJobs(filter);
      setJobs(result.jobs);
      setTotal(result.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load jobs.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  // Subscribe to SSE for the active scrape session
  const subscribeToActiveSession = useCallback(async (signal: AbortSignal) => {
    try {
      const data = await listScrapeSessionsApi();
      if (signal.aborted) return;
      const active = data.sessions.find(
        (s) => s.status === 'queued' || s.status === 'running',
      );
      if (active && active.id !== activeSessionId.current) {
        clearStream();
        activeSessionId.current = active.id;
        const ctrl = scrapeEventStream(
          active.id,
          (event: ScrapeEvent) => {
            console.log('[Jobs SSE event]', event.type, event.jobId ? event.jobId.slice(-8) : '', event.jobTitle);
            // When a job is saved, fetch it and prepend to the list
            if (event.type === 'job_saved' && event.jobId) {
              // Fetch the full job data and prepend it
              getJob(event.jobId)
                .then((fullJob) => {
                  if (signal.aborted) return;
                  console.log('[Jobs] job_saved - prepending job:', fullJob.title);
                  setJobs((prev) => {
                    // Avoid duplicates
                    if (prev.some((j) => j.id === fullJob.id)) return prev;
                    // If on page 1, prepend the new job
                    if (filter.page === 1) {
                      return [fullJob, ...prev];
                    }
                    // On other pages, just track that new jobs are available
                    return prev;
                  });
                  // Update total count
                  setTotal((t) => t + 1);
                  // If not on page 1, increment new jobs counter
                  if (filter.page !== 1) {
                    setNewJobsCount((c) => c + 1);
                  }
                })
                .catch(() => {
                  // Fallback: refetch page 1 if individual fetch fails
                  if (!signal.aborted && filter.page === 1) void fetchJobsInternal();
                });
            }
            // On job_skipped, just increment total (no new job to show)
            if (event.type === 'job_skipped') {
              setTotal((t) => t + 1);
            }
          },
          (err) => {
            console.warn('[Jobs SSE error]', err);
            clearStream();
          },
        );
        streamRef.current = ctrl;
      } else if (!active && activeSessionId.current) {
        clearStream();
        void fetchJobsInternal();
      }
    } catch {
      /* ignore */
    }
  }, [clearStream, fetchJobsInternal, filter.page]);

  const fetchJobs = useCallback(async () => {
    await fetchJobsInternal();
  }, [fetchJobsInternal]);

  // Check if there's a paused scrape session that can be resumed
  const [loadMoreDisabled, setLoadMoreDisabled] = useState(false);

  const handleLoadMore = useCallback(async () => {
    if (loading || loadMoreDisabled) return;

    try {
      setLoading(true);

      // Find the active scrape session (paused = ready for next batch)
      const data = await listScrapeSessionsApi();
      const pausedSession = data.sessions.find(
        (s) => s.status === 'paused',
      );

      if (pausedSession) {
        // Resume the scrape session for the next batch
        await runScrapeSession(pausedSession.id);

        // Poll until the batch completes (status becomes 'paused' or 'completed')
        let attempts = 0;
        const maxAttempts = 60; // 60 * 2s = 120s max
        while (attempts < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2000));
          const session = await getScrapeSession(pausedSession.id);
          if (session && (session.status === 'paused' || session.status === 'completed')) {
            // Batch done, check if there are more batches available
            setLoadMoreDisabled(session.status === 'completed');
            break;
          }
          attempts++;
        }
      } else {
        // No paused session - no more incremental scraping available
        setLoadMoreDisabled(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load more jobs.');
    } finally {
      setLoading(false);
      // Refresh the jobs list to show newly scraped jobs
      fetchJobs();
    }
  }, [loading, loadMoreDisabled, fetchJobs]);

  // Detect whether a scrape session is running/queued so we can auto-refresh
  // the jobs table as new scrape results are saved.
  useEffect(() => {
    const check = async () => {
      try {
        const data = await listScrapeSessionsApi();
        const active = data.sessions.some(
          (s) => s.status === 'queued' || s.status === 'running' || s.status === 'paused',
        );
        console.log('[Jobs] Scrape sessions check:', data.sessions.map(s => ({ id: s.id.slice(-8), status: s.status, saved: s.totalSaved })));
        if (active && !autoRefresh) {
          setAutoRefresh(true);
        } else if (!active && autoRefresh) {
          setAutoRefresh(false);
        }
      } catch {
        /* ignore */
      }
    };
    check();
    const id = setInterval(check, 5000);
    return () => clearInterval(id);
  }, [autoRefresh]);

  // Subscribe to SSE for real-time updates
  useEffect(() => {
    const controller = new AbortController();
    const subscribe = () => void subscribeToActiveSession(controller.signal);
    const refresh = () => {
      if (document.hidden) return;
      subscribe();
      void fetchJobsInternal();
    };
    subscribe();
    const interval = setInterval(subscribe, 5000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      controller.abort();
      clearInterval(interval);
      clearStream();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [subscribeToActiveSession, clearStream, fetchJobsInternal]);

  // Load jobs on mount and whenever the filter changes.
  useEffect(() => {
    clearPoll();
    fetchJobs();
    if (autoRefresh) {
      pollRef.current = setInterval(fetchJobs, 3000); // Faster poll when active
    }
    return () => clearPoll();
  }, [filter, autoRefresh, clearPoll, fetchJobs]);

  // Listen for scrape completion event from Scrape page
  useEffect(() => {
    const handleScrapeCompleted = (e: CustomEvent) => {
      console.log('[Jobs] jn:scrape-completed event received:', e.detail);
      fetchJobs();
    };
    window.addEventListener('jn:scrape-completed', handleScrapeCompleted as EventListener);
    return () => {
      window.removeEventListener('jn:scrape-completed', handleScrapeCompleted as EventListener);
    };
  }, [fetchJobs]);

  // Load resumes when a job is selected.
  useEffect(() => {
    if (!selectedJob) return;
    setResumesLoading(true);
    getDocuments()
      .then((docs) => {
        const resumeList = docs.filter((d) => d.documentType === 'resume');
        setResumes(resumeList);
        if (resumeList.length > 0 && !selectedResumeId) {
          setSelectedResumeId(resumeList[0].id);
        }
      })
      .catch(() => setResumes([]))
      .finally(() => setResumesLoading(false));
  }, [selectedJob]);

  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFilter({ ...filter, page: 1, q: e.target.value });
  };

  const handleSavedState = (jobId: string, savedState: JobView['savedState']) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, savedState } : j)),
    );
    updateUserJob(jobId, { savedState }).catch(() => {
      /* optimistic revert handled by refetch on next poll */
    });
  };

  const handleRefresh = () => {
    fetchJobs();
  };

  const openJobDetail = useCallback((job: JobView) => {
    setSelectedJob(job);
    setDescriptionError('');
    setMatches([]);
    setScoreError(null);
  }, []);

  useEffect(() => {
    setPostingError('');
    if (!jobId) {
      setSelectedJob(null);
      return;
    }
    let active = true;
    void getJob(jobId).then(job => { if (active) openJobDetail(job); }).catch(() => {
      if (active) setPostingError('Could not open this posting. It may have been removed.');
    });
    return () => { active = false; };
  }, [jobId, openJobDetail]);

  const closeJobDetail = () => {
    setSelectedJob(null);
    setScoreError(null);
    if (jobId) navigate('/jobs', { replace: true });
  };

  const handleScoreJob = async (
    resumeId: string,
    provider: AIProviderId = 'ollama',
  ) => {
    if (!selectedJob) return;
    setScoring((prev) => ({ ...prev, [selectedJob.id]: true }));
    setScoreError(null);
    try {
      const report = await scoreJob(selectedJob.id, { resumeId, provider });
      setMatches((prev) => [report, ...prev.filter((m) => m.id !== report.id)]);
      // Refresh the job row so aiScore shows in the table.
      setJobs((prev) =>
        prev.map((j) =>
          j.id === selectedJob!.id ? { ...j, aiScore: report.matchScore } : j,
        ),
      );
    } catch (err) {
      setScoreError(
        err instanceof Error ? err.message : 'Failed to score job.',
      );
    } finally {
      setScoring((prev) => {
        const next = { ...prev };
        delete next[selectedJob!.id];
        return next;
      });
    }
  };

  const loadMatches = async () => {
    if (!selectedJob) return;
    try {
      const data = await getJobMatches(selectedJob.id);
      setMatches(data.matches);
    } catch {
      /* matches load failure is non-fatal */
    }
  };

  useEffect(() => {
    loadMatches();
  }, [selectedJob]);

  // Reset new jobs counter when navigating to page 1
  useEffect(() => {
    if (filter.page === 1) {
      setNewJobsCount(0);
    }
  }, [filter.page]);

  if (!user) return null;
  const tailorPath = lastTailorPath(user.id);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="workspace-heading">Jobs</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{total} saved postings</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tailorPath && (
            <Link to={tailorPath} className="workspace-touch-target inline-flex items-center rounded-lg border border-indigo-300 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-300 dark:hover:bg-indigo-950">
              Continue tailoring
            </Link>
          )}
          {newJobsCount > 0 && filter.page !== 1 && (
            <button
              onClick={() => setFilter((f) => ({ ...f, page: 1 }))}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-[10px] font-semibold text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-900/50 transition"
            >
              <span>↑</span>
              <span>{newJobsCount} new job{newJobsCount > 1 ? 's' : ''} on page 1</span>
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="workspace-touch-target px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 disabled:opacity-60 transition"
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          {autoRefresh && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded bg-green-100 dark:bg-green-900/30 text-[10px] font-semibold text-green-700 dark:text-green-400 border border-green-200 dark:border-green-900/40">
              🔄 live
            </span>
          )}
          {total > 0 && (
            <button
              onClick={async () => {
                if (!window.confirm(`Delete ALL ${total} jobs? This cannot be undone.`)) return;
                try {
                  await deleteAllJobs();
                  setJobs([]);
                  setTotal(0);
                  setNewJobsCount(0);
                } catch (err) {
                  console.error('Failed to delete all jobs:', err);
                  alert('Failed to delete all jobs');
                }
              }}
              className="workspace-touch-target rounded-lg px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/50"
            >
              Delete All
            </button>
          )}
        </div>
      </div>

      <details className="rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900 dark:text-white">Add a posting from a link</summary>
        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const read = (name: string) => String(data.get(name) ?? '').trim();
          const description = read('description');
          setAdding(true);
          setAddError('');
          try {
            const { job } = await addJob({
              title: read('title'), company: read('company') || undefined, canonicalUrl: read('url'),
              description: description || undefined, descriptionStatus: description ? 'complete' : 'missing',
            });
            form.reset();
            form.closest('details')?.removeAttribute('open');
            const saved = await getJob(job.id);
            openJobDetail(saved);
            handleRefresh();
          } catch {
            setAddError('Could not add this posting. Check the title and URL.');
          } finally {
            setAdding(false);
          }
        }}>
          {([['title', 'Job title', 'text'], ['company', 'Company', 'text'], ['url', 'Posting URL', 'url']] as const).map(([name, label, type]) => (
            <label className={`text-sm ${name === 'url' ? 'sm:col-span-2' : ''}`} key={name}>{label}
              <input name={name} type={type} required={name !== 'company'} maxLength={name === 'url' ? 2000 : 200}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-transparent p-2 dark:border-slate-700" />
            </label>
          ))}
          <label className="text-sm sm:col-span-2">Description
            <textarea name="description" maxLength={50_000} className="mt-1 block min-h-24 w-full rounded-lg border border-slate-300 bg-transparent p-2 dark:border-slate-700" />
          </label>
          {addError && <p role="alert" className="text-sm text-red-700 dark:text-red-300 sm:col-span-2">{addError}</p>}
          <button type="submit" disabled={adding} className="workspace-touch-target w-fit rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {adding ? 'Saving…' : 'Save posting'}
          </button>
        </form>
      </details>

      {(postingError || error) && (
        <div role="alert" className="p-3 rounded text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/30">
          {postingError || error}
        </div>
      )}

      {/* Show newly scraped jobs banner when filter might hide them */}
      {(newJobsCount > 0 || (filter.savedState && filter.savedState !== 'none')) && (
        <div className="p-3 rounded bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-900/40 mb-3 flex items-center justify-between flex-wrap gap-2">
          <div className="text-sm text-blue-700 dark:text-blue-400">
            {newJobsCount > 0
              ? `There are ${newJobsCount} newly scraped job${newJobsCount > 1 ? 's' : ''} on page 1.`
              : 'Your current filter may be hiding newly scraped jobs.'}
          </div>
          <button
            onClick={() => setFilter((f) => ({ ...f, page: 1, savedState: undefined }))}
            className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition"
          >
            Show newly scraped jobs
          </button>
        </div>
      )}

      <div className="layer-panel p-3 sm:p-4">
        <div className="mb-4 flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="relative min-w-0 flex-1 basis-full min-[360px]:basis-0 sm:max-w-72">
            <WorkspaceIcon name="search" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
            <input type="search" aria-label="Search jobs" value={filter.q ?? ''} onChange={handleSearch} placeholder="Search jobs…"
              className="workspace-touch-target w-full rounded-lg border border-slate-300 bg-transparent py-2 pl-9 pr-2 text-sm dark:border-slate-600" />
          </div>
          <select
            aria-label="Filter jobs by saved status"
            value={filter.savedState ?? 'none'}
            onChange={(e) => {
              const v = e.target.value;
              setFilter({ ...filter, page: 1, savedState: (v === 'none' ? undefined : v) as JobFilter['savedState'] | undefined });
            }}
            className="workspace-touch-target w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm min-[360px]:w-auto dark:border-slate-600 dark:bg-slate-900"
          >
            <option value="none">All statuses</option>
            <option value="saved">Saved</option>
            <option value="ignored">Ignored</option>
            <option value="viewed">Viewed</option>
          </select>
        </div>

        {jobs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">No jobs yet.</p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
              Start a scrape session from the Scrape page, or import jobs (Phase 3).
            </p>
          </div>
        ) : (
          <>
            <table role="table" aria-label="Saved postings" className="workspace-records w-full text-sm border-collapse">
              <thead role="rowgroup">
                <tr role="row" className="border-b border-slate-200 dark:border-slate-700">
                  <th role="columnheader" className="text-left pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Title</th>
                  <th role="columnheader" className="text-left pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Company</th>
                  <th role="columnheader" className="text-left pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Location</th>
                  <th role="columnheader" className="text-left pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Status</th>
                  <th role="columnheader" className="text-right pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Actions</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {jobs.map((job) => (
                  <tr
                    key={job.id}
                    role="row"
                    className="border-b border-slate-100 dark:border-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800/30 group cursor-pointer"
                    onClick={() => openJobDetail(job)}
                  >
                    <td role="cell" className="workspace-record-title py-2 pr-2">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{job.title}</div>
                      {job.descriptionStatus === 'missing' && (
                        <span className="inline-block rounded border border-amber-200 bg-amber-100 px-1.5 text-[11px] text-amber-800 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300">
                          Missing description
                        </span>
                      )}
                    </td>
                    <td role="cell" data-label="Company" className="py-2 pr-2 text-slate-600 dark:text-slate-400">
                      {job.companyName ?? '—'}
                    </td>
                    <td role="cell" data-label="Location" className="py-2 pr-2 text-slate-600 dark:text-slate-400">
                      {job.location.city || (job.location.remoteType !== 'unspecified' ? job.location.remoteType : '—')}
                    </td>
                    <td role="cell" className="py-2">
                      <span className={`workspace-status ${job.savedState === 'saved' ? 'workspace-status-teal' : job.savedState === 'ignored' ? 'workspace-status-red' : 'workspace-status-neutral'}`}>
                        {job.savedState === 'none' ? 'Not saved' : job.savedState === 'saved' ? 'Saved' : job.savedState === 'ignored' ? 'Ignored' : 'Viewed'}
                      </span>
                      {job.aiScore !== undefined && (
                        <span className="ml-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                          AI: {job.aiScore}
                        </span>
                      )}
                    </td>
                    <td role="cell" className="workspace-record-actions py-2 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <button
                          onClick={(event) => { event.stopPropagation(); openJobDetail(job); }}
                          className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Details
                        </button>
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            handleSavedState(job.id, job.savedState === 'saved' ? 'none' : 'saved');
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          {job.savedState === 'saved' ? 'Unsave' : 'Save'}
                        </button>
                        <button
                          onClick={async (event) => {
                            event.stopPropagation();
                            if (!window.confirm('Delete this job? This cannot be undone.')) return;
                            try {
                              await deleteJob(job.id);
                              setJobs((prev) => prev.filter((item) => item.id !== job.id));
                              setTotal((prev) => prev - 1);
                            } catch (err) {
                              console.error('Failed to delete job:', err);
                              alert('Failed to delete job');
                            }
                          }}
                          className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Pagination - Load more (triggers incremental scrape) */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Showing {jobs.length} of {total} job(s)
              </p>
              <button
                onClick={handleLoadMore}
                disabled={loading || loadMoreDisabled}
                className="workspace-touch-target px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                {loading ? 'Loading…' : loadMoreDisabled ? 'No more jobs' : 'Load more'}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Job detail modal with scoring */}
      {selectedJob && (
        <WorkspaceDialog titleId="job-detail-title" onDismiss={closeJobDetail}>
          <div className="flex min-h-0 flex-col">
            <header className="flex shrink-0 items-start justify-between gap-2 border-b border-slate-200 p-4 dark:border-slate-700">
              <div className="min-w-0 break-words">
                <h2 id="job-detail-title" className="text-lg font-semibold text-slate-900 dark:text-white">
                  {selectedJob.title}
                </h2>
                {selectedJob.companyName && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {selectedJob.companyName}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={closeJobDetail} aria-label="Close job details" className="workspace-icon-button order-last">
                  <WorkspaceIcon name="close" />
                </button>
                <button
                  onClick={async () => {
                    if (!window.confirm('Delete this job? This cannot be undone.')) return;
                    try {
                      await deleteJob(selectedJob.id);
                      setJobs((prev) => prev.filter((j) => j.id !== selectedJob.id));
                      setTotal((prev) => prev - 1);
                      closeJobDetail();
                    } catch (err) {
                      console.error('Failed to delete job:', err);
                      alert('Failed to delete job');
                    }
                  }}
                  className="workspace-touch-target rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/50"
                >
                  Delete
                </button>
              </div>
            </header>
            <div className="workspace-dialog-body space-y-4 p-4">
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 p-3 dark:bg-indigo-950/30">
                {selectedJob.description?.trim() && !selectedJob.isClosed && (
                  <Link to={`/jobs/${selectedJob.id}/tailor${selectedResumeId ? `?resume=${selectedResumeId}` : ''}`}
                    className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                    Tailor resume
                  </Link>
                )}
                <Link to={`/applications/${selectedJob.id}`}
                  className="rounded-lg px-3 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-950">
                  Application workspace
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Company</div>
                  <div className="text-slate-700 dark:text-slate-200">{selectedJob.companyName ?? '—'}</div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Location</div>
                  <div className="text-slate-700 dark:text-slate-200">
                    {selectedJob.location.city || (selectedJob.location.remoteType !== 'unspecified' ? selectedJob.location.remoteType : '—')}
                    {selectedJob.location.region && <span>, {selectedJob.location.region}</span>}
                    {selectedJob.location.country && <span>, {selectedJob.location.country}</span>}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Description</div>
                  <div className="text-slate-700 dark:text-slate-200 capitalize">
                    {descriptionRetryAt ? 'Rate limited' : selectedJob.descriptionStatus}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">AI score</div>
                  <div className="text-slate-700 dark:text-slate-200 font-mono">
                    {selectedJob.aiScore !== undefined ? String(selectedJob.aiScore) : '—'}
                  </div>
                </div>
                {selectedJob.jobType && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Job type</div>
                    <div className="text-slate-700 dark:text-slate-200">{selectedJob.jobType}</div>
                  </div>
                )}
                {selectedJob.workArrangement && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Work arrangement</div>
                    <div className="text-slate-700 dark:text-slate-200">{selectedJob.workArrangement}</div>
                  </div>
                )}
                {selectedJob.postedAt && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Posted</div>
                    <div className="text-slate-700 dark:text-slate-200">{new Date(selectedJob.postedAt).toLocaleDateString()}</div>
                  </div>
                )}
                {selectedJob.provenance?.sourceJobId && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Source Job ID</div>
                    <div className="text-slate-700 dark:text-slate-200 font-mono text-[10px]">{selectedJob.provenance.sourceJobId}</div>
                  </div>
                )}
              </div>

              {selectedJob.description && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-2">Job description</div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                    {selectedJob.description}
                  </div>
                </div>
              )}
              {selectedJob.descriptionStatus !== 'complete' && (
                <details open={selectedJob.descriptionStatus === 'blocked' || !!descriptionRetryAt ? true : undefined} key={selectedJob.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <summary className="cursor-pointer text-sm font-semibold">Add the job description</summary>
                  {retryDate && (
                    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300" role="status">
                      {coolingDown
                        ? `LinkedIn is rate-limiting requests. Retry after ${retryDate.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}, or paste the description below.`
                        : 'The LinkedIn cooldown has ended. You can retry or paste the description below.'}
                    </p>
                  )}
                  {linkedinPosting && /^https:\/\//i.test(linkedinPosting) && (
                    <a href={linkedinPosting} target="_blank" rel="noreferrer" className="mr-3 mt-3 inline-block rounded-lg px-1 py-2 text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300">
                      Open LinkedIn posting ↗
                    </a>
                  )}
                  {selectedJob.provenance.source === 'linkedin' && !selectedJob.isClosed && (
                    <button type="button" disabled={retryingDescription || savingDescription || coolingDown}
                      className="mt-3 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-700"
                      onClick={async () => {
                        setDescriptionError('');
                        setRetryingDescription(true);
                        try {
                          const updated = await retryLinkedInDescription(selectedJob.id);
                          setSelectedJob(current => current?.id === updated.id ? updated : current);
                          setJobs(items => items.map(item => item.id === updated.id ? updated : item));
                          if (updated.descriptionStatus !== 'complete' && !updated.descriptionRetryAt) {
                            setDescriptionError(updated.isClosed
                              ? 'LinkedIn says this posting is no longer available. You can paste a copy below.'
                              : 'LinkedIn did not return a public description. Open the posting and paste the text below.');
                          }
                        } catch {
                          setDescriptionError('Could not retrieve the description. Check the local JobSpy worker or paste the text below.');
                        } finally {
                          setRetryingDescription(false);
                        }
                      }}>
                      {retryingDescription ? 'Retrieving…' : 'Retry LinkedIn description'}
                    </button>
                  )}
                  <form className="mt-3 grid gap-3" onSubmit={async event => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const description = String(data.get('description') ?? '').trim();
                    setDescriptionError('');
                    setSavingDescription(true);
                    try {
                      const updated = await saveJobDescription(selectedJob.id, description);
                      setSelectedJob(current => current?.id === updated.id ? updated : current);
                      setJobs(items => items.map(item => item.id === updated.id ? updated : item));
                    } catch {
                      setDescriptionError('Could not save the job description.');
                    } finally {
                      setSavingDescription(false);
                    }
                  }}>
                    <label className="text-sm">Paste the description from the posting
                      <textarea name="description" defaultValue={selectedJob.description ?? ''} required maxLength={50_000}
                        className="mt-1 block min-h-32 w-full rounded-lg border border-slate-300 bg-transparent p-2 dark:border-slate-700" />
                    </label>
                    {descriptionError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{descriptionError}</p>}
                    <button type="submit" disabled={savingDescription || retryingDescription} className="w-fit rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                      {savingDescription ? 'Saving…' : 'Save description'}
                    </button>
                  </form>
                </details>
              )}

              {/* Phase 6A: Additional JobSpy fields and derived data */}
              {(selectedJob.emails && selectedJob.emails.length > 0) || (selectedJob.provenance?.originalUrl) || (selectedJob.provenance?.canonicalUrl) ? (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-2">Provenance & Contact</div>
                  <div className="space-y-2 text-xs">
                    {selectedJob.emails && selectedJob.emails.length > 0 && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Emails (from source)</div>
                        <div className="text-slate-700 dark:text-slate-200 font-mono">
                          {selectedJob.emails.join(', ')}
                        </div>
                      </div>
                    )}
                    {selectedJob.provenance?.originalUrl && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Original URL</div>
                        <a href={selectedJob.provenance.originalUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-600 dark:text-indigo-400 hover:underline text-[11px] break-all">
                          {selectedJob.provenance.originalUrl}
                        </a>
                      </div>
                    )}
                    {selectedJob.provenance?.canonicalUrl && selectedJob.provenance.canonicalUrl !== selectedJob.provenance.originalUrl && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400">Canonical URL</div>
                        <a href={selectedJob.provenance.canonicalUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-600 dark:text-indigo-400 hover:underline text-[11px] break-all">
                          {selectedJob.provenance.canonicalUrl}
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}

              {/* Derived fields from description (clearly labelled as DERIVED) */}
              {((selectedJob.derivedSkills && selectedJob.derivedSkills.length > 0) ||
                selectedJob.derivedExperienceYears ||
                selectedJob.derivedEducation ||
                (selectedJob.derivedBenefits && selectedJob.derivedBenefits.length > 0) ||
                (selectedJob.derivedRequirements && selectedJob.derivedRequirements.length > 0)) ? (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                  <div className="flex items-center gap-2 mb-3">
                    <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Derived from description (not verified by employer)</div>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900/40">
                      DERIVED
                    </span>
                  </div>
                  <div className="space-y-3 text-xs">
                    {selectedJob.derivedSkills && selectedJob.derivedSkills.length > 0 && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400 mb-1">Skills mentioned</div>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedJob.derivedSkills.map((skill, i) => (
                            <span key={i} className="px-2 py-0.5 text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded border border-slate-200 dark:border-slate-700">
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {selectedJob.derivedExperienceYears && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400 mb-1">Experience mentioned</div>
                        <div className="text-slate-700 dark:text-slate-200">{selectedJob.derivedExperienceYears}</div>
                      </div>
                    )}
                    {selectedJob.derivedEducation && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400 mb-1">Education mentioned</div>
                        <div className="text-slate-700 dark:text-slate-200">{selectedJob.derivedEducation}</div>
                      </div>
                    )}
                    {selectedJob.derivedBenefits && selectedJob.derivedBenefits.length > 0 && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400 mb-1">Benefits mentioned</div>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedJob.derivedBenefits.map((benefit, i) => (
                            <span key={i} className="px-2 py-0.5 text-[10px] font-medium bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded border border-green-200 dark:border-green-900/40">
                              {benefit}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {selectedJob.derivedRequirements && selectedJob.derivedRequirements.length > 0 && (
                      <div>
                        <div className="text-slate-500 dark:text-slate-400 mb-1">Requirements mentioned</div>
                        <ul className="text-slate-600 dark:text-slate-300 space-y-1 list-disc pl-4">
                          {selectedJob.derivedRequirements.map((req, i) => (
                            <li key={i}>{req}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}

              {/* Scoring section */}
              <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Score against resume</div>
                </div>

                {resumesLoading ? (
                  <div className="text-sm text-slate-500">Loading resumes…</div>
                ) : resumes.length === 0 ? (
                  <div className="p-3 rounded border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50">
                    <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                      No resume documents found. Upload a resume (PDF/DOCX) from the Documents page first.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="text-xs text-slate-500 dark:text-slate-400 block mb-1">Resume</label>
                        <select
                          value={selectedResumeId}
                          onChange={(e) => setSelectedResumeId(e.target.value)}
                          className="w-full rounded border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {resumes.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.originalFilename} ({r.textExtractionStatus})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-end">
                        <button
                          onClick={() => {
                            if (!selectedResumeId) return;
                            handleScoreJob(selectedResumeId, 'ollama');
                          }}
                          disabled={scoring[selectedJob.id] || !selectedResumeId}
                          className="w-full py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed transition"
                        >
                          {scoring[selectedJob.id] ? 'Scoring…' : 'Score with Ollama'}
                        </button>
                      </div>
                    </div>

                    {scoreError && (
                      <div className="p-2 rounded text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/30">
                        {scoreError}
                      </div>
                    )}

                    {/* Match report results */}
                    {matches.length > 0 && (
                      <div className="mt-4 border-t border-slate-200 dark:border-slate-700 pt-4">
                        <div className="flex items-center gap-2 mb-3">
                          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Match report</span>
                          <span className={`text-xs font-mono font-bold px-1.5 py-0.5 rounded ${
                            matches[0].matchScore >= 70 ? 'bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400' :
                            matches[0].matchScore >= 40 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400' :
                            'bg-red-100 text-red-700 dark:bg-red-900/20 dark:text-red-400'
                          }`}>
                            {matches[0].matchScore}/100
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {matches[0].provider} · {matches[0].model}
                          </span>
                        </div>
                        {selectedJob.companyName && (
                          <p className="text-xs text-slate-400 dark:text-slate-500 mb-2">
                            {selectedJob.companyName}
                          </p>
                        )}

                        {(() => {
                          const content = matches[0].matchReport as MatchReportContent;
                          if (typeof content.fitSummary === 'string') {
                            return (
                              <div className="mb-3">
                                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                  Fit summary
                                </div>
                                <div className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                                  {content.fitSummary}
                                </div>
                              </div>
                            );
                          }
                          return null;
                        })()}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {(() => {
                            const content = matches[0].matchReport as MatchReportContent;
                            if (!Array.isArray(content.requiredSkills)) return null;
                            return (
                              <div className="mb-3">
                                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                  Required skills
                                </div>
                                <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-1 list-disc pl-4">
                                  {content.requiredSkills.map((s, i) => (
                                    <li key={i}>
                                      {s.skill} <span className="font-normal text-[10px] text-slate-400">({s.status})</span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            );
                          })()}
                          {(() => {
                            const content = matches[0].matchReport as MatchReportContent;
                            if (!Array.isArray(content.cautions)) return null;
                            return (
                              <div className="mb-3">
                                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                  Cautions
                                </div>
                                <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-1 list-disc pl-4">
                                  {content.cautions.map((c, i) => (
                                    <li key={i}>{c}</li>
                                  ))}
                                </ul>
                              </div>
                            );
                          })()}
                          {(() => {
                            const content = matches[0].matchReport as MatchReportContent;
                            if (!Array.isArray(content.relevantKeywords)) return null;
                            return (
                              <div className="mb-3">
                                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                  Relevant keywords
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {content.relevantKeywords.map((kw, i) => (
                                    <span key={i} className="px-2 py-0.5 text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded border border-slate-200 dark:border-slate-700">
                                      {kw}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            );
                          })()}
                        </div>

                        {(() => {
                          const content = matches[0].matchReport as MatchReportContent;
                          if (!Array.isArray(content.suggestedImprovements)) return null;
                          return (
                            <div className="mt-3">
                              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                Suggested improvements
                              </div>
                              <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-1 list-disc pl-4">
                                {content.suggestedImprovements.map((s, i) => (
                                  <li key={i}>{s}</li>
                                ))}
                              </ul>
                            </div>
                          );
                        })()}
                        {(() => {
                          const content = matches[0].matchReport as MatchReportContent;
                          if (typeof content.rubric !== 'string' || !content.rubric) return null;
                          return (
                            <div className="mt-3 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-700">
                              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">
                                Scoring rubric
                              </div>
                              <div className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                                {content.rubric}
                              </div>
                            </div>
                          );
                        })()}

                        <div className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">
                          Generated {new Date(matches[0].generatedAt).toLocaleString()} · status: {matches[0].status}
                        </div>


                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </WorkspaceDialog>
      )}
    </div>
  );
}
