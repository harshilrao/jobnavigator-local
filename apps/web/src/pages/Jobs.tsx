import { useState, useEffect, useCallback } from 'react';
import { JobPages, MatchBadge, RankingControls, useJobRanking } from '@/components/JobRanking';
import { JobMatchPanel } from '@/components/JobMatchPanel';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { WorkspaceDialog } from '@/components/WorkspaceDialog';
import { WorkspaceIcon } from '@/layout/WorkspaceIcon';
import {
  addJob,
  startApplicationRun,
  applicationError,
  getJob,
  saveJobDescription,
  retryLinkedInDescription,
  deleteJob,
  updateUserJob,
  getCurrentUser,
  scrapeEventStream,
  listScrapeSessions as listScrapeSessionsApi,
  type JobView,
  type JobFilter,
  type StreamController,
} from '@/lib/api';

export interface User {
  id: string;
  email: string;
}

const DEFAULT_LIMIT = 10;

function PostingDetails({ job, showSkills }: { job: JobView; showSkills: boolean }) {
  const skills = showSkills ? job.derivedSkills : undefined;
  if (!skills?.length && !job.derivedExperienceYears && !job.derivedEducation &&
    !job.derivedBenefits?.length && !job.derivedRequirements?.length) return null;
  return <details className="border-t border-slate-200 pt-3 text-xs dark:border-slate-700">
    <summary className="cursor-pointer font-semibold">Posting details</summary>
    <p className="my-2 text-slate-500 dark:text-slate-400">Extracted from the description. Check the original wording below.</p>
    <dl className="space-y-2">
      {!!skills?.length && <div><dt className="font-medium">Skills mentioned</dt><dd>{skills.join(' · ')}</dd></div>}
      {job.derivedExperienceYears && <div><dt className="font-medium">Experience</dt><dd>{job.derivedExperienceYears}</dd></div>}
      {job.derivedEducation && <div><dt className="font-medium">Education</dt><dd>{job.derivedEducation}</dd></div>}
      {!!job.derivedBenefits?.length && <div><dt className="font-medium">Benefits</dt><dd>{job.derivedBenefits.join(' · ')}</dd></div>}
      {!!job.derivedRequirements?.length && <div><dt className="font-medium">Requirements</dt>
        <dd><ul className="list-disc space-y-1 pl-4">{job.derivedRequirements.map((item, i) => <li key={i}>{item}</li>)}</ul></dd>
      </div>}
    </dl>
  </details>;
}

export function Jobs() {
  const user = getCurrentUser();
  const { jobId } = useParams();
  const navigate = useNavigate();
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const [descriptionError, setDescriptionError] = useState('');
  const [preparing, setPreparing] = useState('');
  const [prepareError, setPrepareError] = useState('');
  const [savingDescription, setSavingDescription] = useState(false);
  const [retryingDescription, setRetryingDescription] = useState(false);
  const list = useJobRanking(DEFAULT_LIMIT);
  const { jobs, setJobs, total, filter, setFilter, refresh: fetchJobs, loading, error, resumes, active } = list;
  const [newJobsCount, setNewJobsCount] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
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

  // Refresh the ranked page in batches. A newly saved posting may belong on any page.
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let sessionId: string | undefined;
    let stream: StreamController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshSoon = () => {
      if (!timer) timer = setTimeout(() => { timer = undefined; fetchJobs(); }, 400);
    };
    const check = async () => {
      try {
        const { sessions } = await listScrapeSessionsApi();
        if (disposed) return;
        const running = sessions.find(s => s.status === 'running' || s.status === 'queued');
        setAutoRefresh(!!running);
        if (sessionId === running?.id) return;
        stream?.close();
        if (sessionId) refreshSoon();
        sessionId = running?.id;
        if (!running) return;
        stream = scrapeEventStream(running.id, event => {
          if (event.type === 'job_saved' && filter.page > 1) setNewJobsCount(count => count + 1);
          if (event.type === 'job_saved' || event.type === 'job_skipped' || event.type === 'complete') refreshSoon();
        }, () => { sessionId = undefined; refreshSoon(); });
      } catch { /* Retry session discovery on the next poll. */ }
    };
    void check();
    const interval = setInterval(check, 5000);
    window.addEventListener('jn:scrape-completed', refreshSoon);
    return () => {
      disposed = true;
      stream?.close();
      clearInterval(interval);
      clearTimeout(timer);
      window.removeEventListener('jn:scrape-completed', refreshSoon);
    };
  }, [active, fetchJobs, filter.page]);

  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFilter({ ...filter, page: 1, q: e.target.value });
  };

  const handleSavedState = (jobId: string, savedState: JobView['savedState']) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, savedState } : j)),
    );
    updateUserJob(jobId, { savedState }).then(() => {
      if (filter.savedState) fetchJobs();
    }).catch(fetchJobs);
  };

  const handleRefresh = () => {
    fetchJobs();
  };

  const openJobDetail = useCallback((job: JobView) => {
    setPrepareError('');
    setSelectedJob(job);
    setDescriptionError('');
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
    if (jobId) navigate('/jobs', { replace: true });
  };

  const prepare = async (job: JobView, fcc = false) => {
    if (preparing || !list.ready || !list.resumeId || job.isClosed) return;
    setPrepareError('');
    setPreparing(job.id);
    try {
      const run = fcc ? await startApplicationRun(job.id, list.resumeId, true) : await startApplicationRun(job.id, list.resumeId);
      setSelectedJob(null);
      navigate(run.status === 'ready' ? '/applications/' + run.jobId : '/applications/runs/' + run.id);
    } catch (error) {
      setPrepareError(applicationError(error));
    } finally {
      setPreparing('');
    }
  };

  // Reset new jobs counter when navigating to page 1
  useEffect(() => {
    if (filter.page === 1) {
      setNewJobsCount(0);
    }
  }, [filter.page]);

  if (!user) return null;
  const showMatch = !!(list.ready && list.resumeId && selectedJob?.description?.trim() && !selectedJob.isClosed);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="workspace-heading">Jobs</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{total} {total === 1 ? 'posting' : 'postings'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {newJobsCount > 0 && filter.page !== 1 && (
            <button
              onClick={() => setFilter((f) => ({ ...f, page: 1 }))}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-[10px] font-semibold text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-900/50 transition"
            >
              <span>↑</span>
              <span>{newJobsCount} new job{newJobsCount > 1 ? 's' : ''} · Back to first page</span>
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
              ? `There are ${newJobsCount} newly scraped job${newJobsCount > 1 ? 's' : ''}.`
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
        <div className="mb-4"><RankingControls list={list} /></div>
        <p className="mb-3 text-xs leading-5 text-slate-600 dark:text-slate-300">
          Choose a base resume, then select <strong>Autopilot</strong> on a posting. ChatGPT (when enabled) and FCC may send the posting and resume content
          to configured AI providers. You review the documents before export.
        </p>
        {!selectedJob && prepareError && <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300">
          {prepareError} <Link className="underline" to="/applications">Open Applications</Link>
        </p>}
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
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {loading || !list.ready ? 'Loading jobs…' : list.onlyMatches ? 'No jobs meet the ATS target yet. Choose Best ATS match first to see all scores.' : 'No jobs found.'}
            </p>
          </div>
        ) : (
          <>
            <table role="table" aria-label="Job postings" className="workspace-records w-full text-sm border-collapse">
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
                      <MatchBadge score={job.atsScore} onOpen={() => openJobDetail(job)} />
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
                    </td>
                    <td role="cell" className="workspace-record-actions py-2 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        {!job.isClosed && (
                          <button type="button" disabled={!list.ready || !list.resumeId || !!preparing}
                            onClick={event => { event.stopPropagation(); void prepare(job, true); }}
                            className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                            {preparing === job.id ? 'Starting…' : 'Autopilot'}
                          </button>
                        )}
                        <button
                          onClick={(event) => { event.stopPropagation(); openJobDetail(job); }}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold dark:border-slate-600"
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
                              fetchJobs();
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
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Showing {jobs.length} of {total} job(s)
              </p>
              <JobPages list={list} />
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
                      fetchJobs();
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
                {!selectedJob.isClosed && <>
                  <button type="button" disabled={!list.ready || !list.resumeId || !!preparing}
                    className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    onClick={() => void prepare(selectedJob, true)}>
                    {preparing ? 'Starting…' : 'Autopilot'}
                  </button>
                  <button type="button" disabled={!list.ready || !list.resumeId || !!preparing}
                    className="rounded-lg border border-indigo-300 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-indigo-800"
                    onClick={() => void prepare(selectedJob)}>
                    Prepare application
                  </button>
                  <p className="basis-full text-xs leading-5 text-slate-600 dark:text-slate-300">
                    Autopilot shares job and resume content with FCC providers and ChatGPT if enabled. Prepare application uses local Ollama.
                  </p>
                </>}
                {list.ready && !list.resumes.length && !selectedJob.isClosed &&
                  <Link className="text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300" to="/documents">
                    Use your profile or upload a base resume
                  </Link>}
                {selectedJob.description?.trim() && !selectedJob.isClosed && (
                  <Link to={`/jobs/${selectedJob.id}/tailor${list.resumeId ? `?resume=${list.resumeId}` : ''}`}
                    className="rounded-lg px-3 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-950">
                    Tailor resume
                  </Link>
                )}
                {showMatch && list.resumeId !== 'persona' && (
                  <Link to={`/jobs/${selectedJob.id}/cover-letter?resume=${list.resumeId}`}
                    className="rounded-lg px-3 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-950">
                    Create cover letter
                  </Link>
                )}
                <Link to={`/applications/${selectedJob.id}`}
                  className="rounded-lg px-3 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-950">
                  Application workspace
                </Link>
                {prepareError && <p role="alert" className="basis-full text-sm text-red-700 dark:text-red-300">
                  {prepareError} <Link className="underline" to="/applications">Open Applications</Link>
                </p>}
              </div>
              {list.ready && list.resumeId && !selectedJob.isClosed && (
                <section className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{showMatch ? 'Job match and keywords' : 'Resume for this application'}</h3>
                    <select value={list.resumeId} aria-label="Resume for job ranking and report"
                      onChange={event => list.select(event.target.value, list.order)}
                      className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white p-2 text-xs sm:max-w-64 dark:border-slate-700 dark:bg-slate-900">
                      {resumes.map(resume => <option key={resume.id} value={resume.id}>{resume.originalFilename}</option>)}
                      <option value="persona">My profile</option>
                    </select>
                  </div>
                  {showMatch && <JobMatchPanel key={[selectedJob.id, selectedJob.updatedAt, list.resumeId].join(':')}
                    job={selectedJob} resumeId={list.resumeId} />}
                </section>
              )}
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

              <PostingDetails job={selectedJob} showSkills={!showMatch} />
              {selectedJob.description && (
                <details className="border-t border-slate-200 dark:border-slate-700 pt-3">
                  <summary className="cursor-pointer text-xs font-semibold mb-2">Original job description</summary>
                  <div className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                    {selectedJob.description}
                  </div>
                </details>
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
                          fetchJobs();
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
                      fetchJobs();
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

            </div>
          </div>
        </WorkspaceDialog>
      )}
    </div>
  );
}
