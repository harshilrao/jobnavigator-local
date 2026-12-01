import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { RecordedApplicationStatusSchema, type RecordedApplicationStatus } from '@jobnavigator/shared';
import { ApplicantProfileForm } from '../components/ApplicantProfileForm';
import { ApplicationStatusBadge } from '../components/ApplicationStatusBadge';
import {
  getApplicationWorkspace, listApplications, queueApplication, recordApplicationStatus,
  type ApplicationStatus, type ApplicationView, type ApplicationWorkspace,
} from '../lib/api';

const labels: Record<ApplicationStatus, string> = {
  queued: 'Queued', preparing: 'Preparing', submitting: 'Submitting', action_required: 'Needs attention',
  unconfirmed: 'Submission unconfirmed', applied: 'Applied', assessment: 'Assessment',
  interview: 'Interview', offer: 'Offer received', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
};
const pending = new Set<ApplicationStatus>(['queued', 'preparing', 'submitting']);
const sourceNames: Record<string, string> = {
  linkedin: 'LinkedIn', indeed: 'Indeed', zip_recruiter: 'ZipRecruiter', glassdoor: 'Glassdoor',
  google: 'Google', greenhouse: 'Greenhouse', lever: 'Lever',
};
const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6';
const primary = 'inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
const select = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

const formatTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Applications() {
  const { jobId } = useParams();
  return jobId ? <ApplicationDetail key={jobId} jobId={jobId} /> : <ApplicationList />;
}

function ApplicationList() {
  const [items, setItems] = useState<ApplicationView[]>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | ApplicationStatus>('all');

  useEffect(() => {
    let mounted = true;
    const refresh = () => listApplications().then(result => {
      if (mounted) {
        setItems(result);
        setError('');
      }
    }).catch(() => { if (mounted) setError('Could not load your applications.'); });
    void refresh();
    const timer = window.setInterval(refresh, 5_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, []);

  const metrics = [
    { label: 'Tracked', count: items?.length },
    { label: 'Needs attention', count: items?.filter(item => ['action_required', 'unconfirmed'].includes(item.status)).length },
    { label: 'Interviews', count: items?.filter(item => item.status === 'interview').length },
    { label: 'Offers and acceptances', count: items?.filter(item => ['offer', 'accepted'].includes(item.status)).length },
  ];
  const rows = items?.filter(item => filter === 'all' || item.status === filter);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950 dark:text-white">Applications</h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">Follow submissions and record employer responses in one place.</p>
        </div>
        <Link to="/scrape" className={primary}>Find jobs</Link>
      </header>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(metric => (
          <div className={card} key={metric.label}>
            <dt className="text-sm text-slate-600 dark:text-slate-400">{metric.label}</dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums text-slate-950 dark:text-white">{metric.count ?? '—'}</dd>
          </div>
        ))}
      </dl>
      <section className={card}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-base font-semibold text-slate-950 dark:text-white">Application history</h2>
          <label className="text-sm">
            <span className="sr-only">Filter by status</span>
            <select className={select} value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
              <option value="all">All statuses</option>
              {Object.entries(labels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
            </select>
          </label>
        </div>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {!items && !error && <p role="status" className="text-sm text-slate-500">Loading applications…</p>}
        {rows?.length === 0 && (
          <p className="py-6 text-sm text-slate-600 dark:text-slate-400">
            {items?.length ? 'No applications match this status.' : 'Open a saved job to prepare your first application.'}
          </p>
        )}
        {rows && rows.length > 0 && (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map(item => (
              <li key={item.jobId}>
                <Link to={`/applications/${item.jobId}`} className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-2 py-4 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {[item.company, sourceNames[item.source] ?? item.source, formatTime(item.updatedAt)].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <ApplicationStatusBadge status={item.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ApplicationDetail({ jobId }: { jobId: string }) {
  const [query] = useSearchParams();
  const [workspace, setWorkspace] = useState<ApplicationWorkspace>();
  const [resume, setResume] = useState('');
  const [letter, setLetter] = useState('');
  const [generateLetter, setGenerateLetter] = useState(true);
  const [manual, setManual] = useState<RecordedApplicationStatus>('applied');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    const refresh = () => getApplicationWorkspace(jobId).then(data => {
      if (!mounted) return;
      setWorkspace(data);
      setResume(current => data.documents.some(doc => doc.id === current && doc.type === 'resume') ? current
        : data.documents.find(doc => doc.id === query.get('resume') && doc.type === 'resume')?.id
          ?? data.documents.find(doc => doc.type === 'resume')?.id ?? '');
      setLetter(current => current || data.documents.find(doc => doc.id === query.get('coverLetter') && doc.type === 'cover-letter')?.id || '');
    }).catch(err => { if (mounted) setError(err instanceof Error ? err.message : 'Could not load the job.'); });
    void refresh();
    const timer = window.setInterval(refresh, 4_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [jobId, query]);

  const record = workspace?.application;
  const sending = record && pending.has(record.status);
  const canQueue = !workspace?.unavailableReason && (!record || record.status === 'action_required');
  const docLabel = (doc: ApplicationWorkspace['documents'][number]) =>
    [doc.templateName, formatTime(doc.updatedAt)].filter(Boolean).join(' · ');

  const update = async (action: () => Promise<ApplicationView>) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      setWorkspace(current => current && { ...current, application: result });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The application could not be updated.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link to="/applications" className="text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300">← All applications</Link>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">{error}</p>}
      {!workspace && !error && <p role="status" className="text-sm text-slate-500">Loading application…</p>}
      {workspace && (
        <>
          <header className="flex flex-wrap items-center justify-between gap-4 py-2">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-slate-950 dark:text-white">{workspace.title}</h1>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                {[workspace.company, sourceNames[workspace.source] ?? workspace.source].filter(Boolean).join(' · ')}
              </p>
            </div>
            {workspace.url && <a className={secondary} href={workspace.url} target="_blank" rel="noreferrer">Open posting ↗</a>}
          </header>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <div className="space-y-4">
              <section className={card}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-semibold text-slate-950 dark:text-white">Application documents</h2>
                  <Link to={`/jobs/${jobId}/generated-documents`} className="text-sm font-medium text-indigo-700 hover:underline dark:text-indigo-300">View saved documents</Link>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link className={secondary} to={`/jobs/${jobId}/tailor`}>Tailor resume</Link>
                  <Link className={secondary} to={`/jobs/${jobId}/cover-letter${resume ? `?resume=${resume}` : ''}`}>Create cover letter</Link>
                </div>
                {workspace.unavailableReason && <p className="mt-4 text-sm leading-6 text-slate-600 dark:text-slate-400">{workspace.unavailableReason}</p>}
                {canQueue && (
                  <form className="mt-5 space-y-4 border-t border-slate-100 pt-5 dark:border-slate-800" onSubmit={event => {
                    event.preventDefault();
                    void update(() => queueApplication(jobId, { resumeId: resume, coverLetterId: letter || undefined, generateCoverLetter: !letter && generateLetter }));
                  }}>
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>Approved resume</span>
                      <select className={select} value={resume} onChange={event => setResume(event.target.value)} required>
                        <option value="" disabled>Approve a resume for this job</option>
                        {workspace.documents.filter(doc => doc.type === 'resume').map(doc => <option key={doc.id} value={doc.id}>{docLabel(doc)}</option>)}
                      </select>
                    </label>
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>Approved cover letter</span>
                      <select className={select} value={letter} onChange={event => setLetter(event.target.value)}>
                        <option value="">None selected</option>
                        {workspace.documents.filter(doc => doc.type === 'cover-letter').map(doc => <option key={doc.id} value={doc.id}>{docLabel(doc)}</option>)}
                      </select>
                    </label>
                    {!letter && (
                      <label className="flex items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-1" checked={generateLetter} onChange={event => setGenerateLetter(event.target.checked)} />
                        <span>Generate and send a cover letter if the employer requires one.</span>
                      </label>
                    )}
                    <p className="text-sm leading-6 text-slate-600 dark:text-slate-400">
                      JobNavigator will send the selected documents and use your saved profile and exact screening answers.
                    </p>
                    <button className={primary} disabled={busy || !resume}>{busy ? 'Saving…' : record ? 'Retry automatic submission' : 'Submit application'}</button>
                  </form>
                )}
                {!sending && <ApplicantProfileForm />}
              </section>

              <section className={card}>
                <h2 className="font-semibold text-slate-950 dark:text-white">Record an employer update</h2>
                <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault();
                  void update(() => recordApplicationStatus(jobId, manual));
                }}>
                  <label className="min-w-40 flex-1">
                    <span className="sr-only">Application outcome</span>
                    <select className={select} value={manual} onChange={event => setManual(event.target.value as RecordedApplicationStatus)} disabled={Boolean(sending)}>
                      {RecordedApplicationStatusSchema.options.map(status => <option key={status} value={status}>{labels[status]}</option>)}
                    </select>
                  </label>
                  <button className={secondary} disabled={busy || Boolean(sending)}>Save update</button>
                </form>
              </section>
            </div>

            <section className={card}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-slate-950 dark:text-white">Activity</h2>
                {record && <ApplicationStatusBadge status={record.status} />}
              </div>
              {record ? (
                <ol aria-live="polite" className="mt-4 space-y-4 border-l border-slate-200 pl-4 dark:border-slate-700">
                  {[...record.timeline].reverse().map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      <p className="text-sm font-semibold">{labels[event.status]}</p>
                      <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">{event.message}</p>
                      <time className="mt-1 block text-xs text-slate-500 dark:text-slate-400" dateTime={event.at}>{formatTime(event.at)}</time>
                    </li>
                  ))}
                </ol>
              ) : <p className="mt-4 text-sm text-slate-600 dark:text-slate-400">No submission has been recorded for this job.</p>}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
