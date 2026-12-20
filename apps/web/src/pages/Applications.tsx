import { useTabActive } from '@/layout/WorkspaceTabs';
import type { ApplicationRunSummary } from '@jobnavigator/shared';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApplicationDraftSchema, RecordedApplicationStatusSchema, type ApplicationDraft, type RecordedApplicationStatus } from '@jobnavigator/shared';
import { ApplicantProfileForm } from '../components/ApplicantProfileForm';
import { ApplicationAssist } from '../components/ApplicationAssist';
import { GmailApplicationUpdates } from '../components/GmailApplicationUpdates';
import { ApplicationStatusBadge } from '../components/ApplicationStatusBadge';
import {
  getApplicationWorkspace, listApplications, recordApplicationStatus, saveApplicationDraft,
  listApplicationRuns, downloadApplicationFile, recordUnconfirmedAttempt, applicationError,
  type ApplicationStatus, type ApplicationView, type ApplicationWorkspace,
} from '../lib/api';

const labels: Record<ApplicationStatus, string> = {
  saved: 'Saved', ready_for_review: 'Ready for review',
  queued: 'Queued', preparing: 'Preparing', submitting: 'Submitting', action_required: 'Needs attention',
  unconfirmed: 'Submission unconfirmed', applied: 'Applied', assessment: 'Assessment',
  interview: 'Interview', offer: 'Offer received', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
};
const sourceNames: Record<string, string> = {
  linkedin: 'LinkedIn', indeed: 'Indeed', zip_recruiter: 'ZipRecruiter', glassdoor: 'Glassdoor',
  google: 'Google',
};
const card = 'layer-panel p-4 sm:p-6';
const primary = 'workspace-touch-target inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const secondary = 'workspace-touch-target inline-flex items-center justify-center rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
const select = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

const formatTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const docLabel = (doc: ApplicationWorkspace['documents'][number]) =>
  [doc.templateName, formatTime(doc.updatedAt)].filter(Boolean).join(' · ');

function ApplicationReview({ workspace, busy, save }: {
  workspace: ApplicationWorkspace;
  busy: boolean;
  save: (draft: ApplicationDraft) => void;
}) {
  const record = workspace.application;
  const status = ApplicationDraftSchema.shape.status.safeParse(record?.status);
  const [draft, setDraft] = useState<ApplicationDraft>({
    status: status.success ? status.data : 'saved', resumeId: record?.resumeId ?? null,
    coverLetterId: record?.coverLetterId ?? null, notes: record?.notes ?? '', answers: record?.answers ?? '',
  });
  const editable = !record || status.success;

  return (
    <section className={card}>
      <h2 className="font-semibold text-slate-950 dark:text-white">Application review</h2>
      {workspace.url && <a className="mt-2 block break-all text-sm text-indigo-700 underline dark:text-indigo-300" href={workspace.url}
        target="_blank" rel="noreferrer">{workspace.url}</a>}
      <ApplicantProfileForm />
      <form className="mt-4 space-y-4" onSubmit={event => {
        event.preventDefault();
        if (editable && !busy) save(draft);
      }}>
        <fieldset disabled={busy || !editable} className="space-y-4">
          <label className="grid gap-1.5 text-sm font-medium">
            Draft status
            <select className={select} value={editable ? draft.status : record?.status}
              onChange={event => setDraft({ ...draft, status: event.target.value as ApplicationDraft['status'] })}>
              {editable
                ? ApplicationDraftSchema.shape.status.options.map(option => <option key={option} value={option}>{labels[option]}</option>)
                : record && <option value={record.status}>{labels[record.status]}</option>}
            </select>
          </label>
          {(['resumeId', 'coverLetterId'] as const).map(field => {
            const type = field === 'resumeId' ? 'resume' : 'cover-letter';
            const options = workspace.documents.filter(doc => doc.type === type);
            const selected = draft[field];
            return (
              <label key={field} className="grid gap-1.5 text-sm font-medium">
                {type === 'resume' ? 'Resume version' : 'Cover letter version'}
                <select className={select} value={selected ?? ''} onChange={event => setDraft({ ...draft, [field]: event.target.value || null })}>
                  <option value="">No document selected</option>
                  {selected && !options.some(doc => doc.id === selected) && <option value={selected}>Previously selected version is unavailable</option>}
                  {options.map(doc => <option key={doc.id} value={doc.id}>{docLabel(doc)}</option>)}
                </select>
              </label>
            );
          })}
          <label className="grid gap-1.5 text-sm font-medium">
            Application questions and answers
            <textarea className={select} rows={4} maxLength={8000} value={draft.answers}
              onChange={event => setDraft({ ...draft, answers: event.target.value })} />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Private notes
            <textarea className={select} rows={3} maxLength={4000} value={draft.notes}
              onChange={event => setDraft({ ...draft, notes: event.target.value })} />
          </label>
        </fieldset>
        {editable && <button className={primary} disabled={busy}>Save draft</button>}
      </form>
      {workspace.assistUrl && <ApplicationAssist jobId={workspace.jobId} url={workspace.assistUrl}
        resumeContact={workspace.resumeContact} ready={record?.status === 'ready_for_review'} />}
    </section>
  );
}

export function Applications() {
  const { jobId } = useParams();
  return jobId ? <ApplicationDetail key={jobId} jobId={jobId} /> : <ApplicationList />;
}

function ApplicationList() {
  const visible = useTabActive();
  const [items, setItems] = useState<ApplicationView[]>();
  const [runs, setRuns] = useState<ApplicationRunSummary[]>([]);
  const [runsError, setRunsError] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | ApplicationStatus>('all');

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    const refresh = () => {
      void listApplicationRuns().then(result => {
        if (mounted) { setRuns(result); setRunsError(false); }
      }).catch(() => { if (mounted) setRunsError(true); });
      return listApplications().then(result => {
        if (mounted) {
          setItems(result);
          setError('');
        }
      }).catch(() => { if (mounted) setError('Could not load your applications.'); });
    };
    void refresh();
    const timer = window.setInterval(refresh, 5_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [visible]);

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
          <h1 className="workspace-heading">Applications</h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">Follow submissions and record employer responses in one place.</p>
        </div>
        <Link to="/scrape" className={primary}>Find jobs</Link>
      </header>
      {runsError && <p role="alert" className="text-sm">Could not refresh application preparation. Retrying…</p>}
      {runs.length > 0 && <section className={card}>
        <h2 className="font-semibold">Application Autopilot</h2>
        <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
          {runs.map(run => <li key={run.id}>
            <Link className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm" to={'/applications/runs/' + run.id}>
              <div><p className="font-semibold">{[run.title, run.company].filter(Boolean).join(' · ')}</p>
                <p className="mt-1 text-slate-600 dark:text-slate-400">{run.message}</p></div>
              <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                {run.step === 'confirm' ? 'Confirm skills' : run.status === 'review' ? 'Review package' : 'Open progress'} →
              </span>
            </Link>
          </li>)}
        </ul>
      </section>}
      <GmailApplicationUpdates applications={items ?? []}
        onUpdate={updated => setItems(current => [updated, ...(current ?? []).filter(item => item.jobId !== updated.jobId)])} />
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(metric => (
          <div className="layer-panel p-3 sm:p-5" key={metric.label}>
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
                <Link to={`/applications/${item.jobId}`} className="flex flex-wrap items-start justify-between gap-2 rounded-xl px-2 py-4 hover:bg-slate-50 dark:hover:bg-slate-800/60 sm:items-center">
                  <div className="min-w-0 flex-1 basis-44 break-words">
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
  const visible = useTabActive();
  const [query] = useSearchParams();
  const [workspace, setWorkspace] = useState<ApplicationWorkspace>();
  const [resume, setResume] = useState('');
  const [manual, setManual] = useState<RecordedApplicationStatus | ''>('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    const refresh = () => getApplicationWorkspace(jobId).then(data => {
      if (!mounted) return;
      setWorkspace(data);
      setResume(current => data.documents.some(doc => doc.id === current && doc.type === 'resume') ? current
        : data.documents.find(doc => doc.id === query.get('resume') && doc.type === 'resume')?.id
          ?? data.documents.find(doc => doc.type === 'resume')?.id ?? '');
    }).catch(err => { if (mounted) setError(err instanceof Error ? err.message : 'Could not load the job.'); });
    void refresh();
    return () => { mounted = false; };
  }, [jobId, query, visible]);

  const record = workspace?.application;
  const prepared = record?.status === 'ready_for_review' && !!record.resumeId;
  const files = workspace?.documents.filter(doc => doc.fileName?.match(/\.(pdf|docx)$/) &&
    (doc.id === record?.resumeId || doc.id === record?.coverLetterId)) ?? [];
  const update = async (action: () => Promise<ApplicationView>) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      setWorkspace(current => current && { ...current, application: result });
      if (result.status === 'ready_for_review') setWorkspace(await getApplicationWorkspace(jobId));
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
          {files.length > 0 && <section className={card + ' space-y-3'}>
            <h2 className="font-semibold">{record?.status === 'ready_for_review' ? 'Finish your application' : 'Application files'}</h2>
            {workspace.unavailableReason && <p className="text-sm">{workspace.unavailableReason}</p>}
            {record?.status === 'ready_for_review' && !workspace.unavailableReason && <p className="text-sm">
              Your files are ready. {workspace.assistUrl ? 'Use assisted autofill below or open the form.' : 'Open the posting to continue.'}
              {' '}Attach these files, check the answers and submit on the employer site. Record the outcome below.
            </p>}
            {record?.status === 'unconfirmed' && <p className="text-sm">Check for a receipt in your email or employer account before trying again.</p>}
            <div className="flex flex-wrap gap-2">
              {files.map(file => <button key={file.id} className={secondary}
                onClick={() => void downloadApplicationFile(jobId, file.id, file.fileName!).catch(err => setError(applicationError(err)))}>
                Download {file.type === 'resume' ? 'resume' : 'cover letter'} · {file.fileName!.split('.').pop()?.toUpperCase()}
              </button>)}
              {record?.status === 'ready_for_review' && !workspace.unavailableReason && (workspace.assistUrl || workspace.url) &&
                <a href={workspace.assistUrl || workspace.url} className={primary} target="_blank" rel="noreferrer">Open employer site ↗</a>}
            </div>
            {prepared && record.answers && <details>
              <summary className="cursor-pointer text-sm font-semibold">Prepared answers</summary>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm">{record.answers}</p>
            </details>}
            {prepared && workspace.assistUrl && <ApplicationAssist key={record.updatedAt} jobId={jobId} url={workspace.assistUrl}
              ready resumeContact={workspace.resumeContact} />}
          </section>}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <div className="space-y-4">
              <details open={prepared && files.length > 0 ? undefined : true}>
                <summary className="mb-3 cursor-pointer text-sm font-semibold">{prepared ? 'Edit documents, answers or notes' : 'Application workspace'}</summary>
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
                  {workspace.documents.some(doc => doc.type === 'resume') && (
                    <label className="mt-4 grid gap-1.5 text-sm font-medium">
                      Resume for the cover letter
                      <select className={select} value={resume} onChange={event => setResume(event.target.value)}>
                        {workspace.documents.filter(doc => doc.type === 'resume').map(doc => (
                          <option key={doc.id} value={doc.id}>{docLabel(doc)}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </section>

                <ApplicationReview key={record?.updatedAt ?? 'new'}
                  workspace={prepared && files.length ? { ...workspace, assistUrl: undefined } : workspace} busy={busy}
                  save={draft => void update(() => saveApplicationDraft(jobId, draft))} />
              </details>

              <section className={card}>
                <h2 className="font-semibold text-slate-950 dark:text-white">Record an employer update</h2>
                {record?.status === 'ready_for_review' && <button className={secondary + ' mt-3'} disabled={busy}
                  onClick={() => void update(() => recordUnconfirmedAttempt(jobId))}>I submitted but have no confirmation</button>}
                <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault();
                  if (manual && (manual !== 'applied' || confirmed)) {
                    void update(() => recordApplicationStatus(jobId, manual, manual === 'applied' ? true : undefined));
                  }
                }}>
                  <label className="min-w-40 flex-1">
                    <span className="sr-only">Application outcome</span>
                    <select className={select} value={manual} onChange={event => {
                      setManual(event.target.value as RecordedApplicationStatus | '');
                      setConfirmed(false);
                    }}>
                      <option value="">Choose a status</option>
                      {RecordedApplicationStatusSchema.options.map(status => <option key={status} value={status}>{labels[status]}</option>)}
                    </select>
                  </label>
                  {manual === 'applied' && (
                    <label className="flex w-full items-center gap-2 text-sm">
                      <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
                      I confirmed that my application was submitted.
                    </label>
                  )}
                  <button className={secondary} disabled={busy || !manual || (manual === 'applied' && !confirmed)}>Save update</button>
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
                      {event.sourceUrl && <a href={event.sourceUrl} target="_blank" rel="noreferrer"
                        className="text-xs font-medium text-indigo-700 underline dark:text-indigo-300">Open source email</a>}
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
