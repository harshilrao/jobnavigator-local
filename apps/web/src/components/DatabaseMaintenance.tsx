import { useState } from 'react';
import { Link } from 'react-router-dom';
import { maintenanceActions, type MaintenanceAction, type MaintenancePreview } from '@jobnavigator/shared';
import { applyMaintenance, previewMaintenance } from '@/lib/api';

const labels: Record<MaintenanceAction, string> = {
  refresh: 'Refresh keywords and posting details',
  legacy: 'Remove obsolete AI score fields',
  archive: 'Archive reports from older scoring versions',
  version: 'Label current reports with their scoring version',
};
const stats = {
  jobs: 'Job postings', saved: 'Saved jobs', withoutDescription: 'Missing description',
  resumes: 'Uploaded resumes', applications: 'Applications', documents: 'Generated documents',
  reports: 'Match reports', archived: 'Archived reports',
};
const button = 'workspace-touch-target rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50';
const muted = 'text-sm text-slate-600 dark:text-slate-300';

export function DatabaseMaintenance() {
  const [preview, setPreview] = useState<MaintenancePreview>();
  const [selected, setSelected] = useState<MaintenanceAction[]>([]);
  const [busy, setBusy] = useState<'preview' | 'apply'>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function inspect() {
    setBusy('preview');
    setError('');
    setMessage('');
    setPreview(undefined);
    setSelected([]);
    try {
      setPreview(await previewMaintenance());
    } catch {
      setError('Could not inspect your records. Try again.');
    } finally { setBusy(undefined); }
  }

  async function apply() {
    if (!preview || !selected.length || busy) return;
    const changes = selected.map(key => labels[key] + ' (' + preview.counts[key] + ')');
    if (!window.confirm(['Apply these changes to your account?', ...changes,
      'Job descriptions, applications and documents will stay intact.'].join('\n'))) return;
    setBusy('apply');
    setError('');
    try {
      const result = await applyMaintenance(preview.revision, selected);
      setMessage(`Job postings updated · ${result.jobsUpdated}. Match reports updated · ${result.reportsUpdated}.`
        + (result.skipped ? ` Skipped ${result.skipped} due to concurrent changes. Preview again to review them.` : ''));
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith('API 409')
        ? 'Records changed since your preview. Nothing was applied. Preview again to see the latest changes.'
        : 'Maintenance could not finish. Preview again to check which changes remain.');
    } finally {
      setPreview(undefined);
      setSelected([]);
      setBusy(undefined);
    }
  }

  return <section aria-label="Database maintenance" className="layer-panel space-y-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">Database maintenance</h3>
        <p className={muted}>Check your account for outdated job details, scores and duplicate listings.</p>
      </div>
      <button className={button + ' border border-slate-300 dark:border-slate-700'} type="button" disabled={!!busy} onClick={inspect}>
        {busy === 'preview' ? 'Checking records…' : preview ? 'Preview again' : 'Preview changes'}
      </button>
    </div>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {message && <p role="status" className={muted}>{message}</p>}
    {preview && <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(Object.keys(stats) as (keyof typeof stats)[]).map(key =>
          <div key={key} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
            <dt className="text-xs text-slate-500 dark:text-slate-400">{stats[key]}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">{preview.stats[key]}</dd>
          </div>)}
      </dl>
      <p className={muted}>Preview only · Keyword extraction v{preview.versions.keywords} · Job scoring v{preview.versions.scoring}</p>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Possible duplicate groups ({preview.duplicates.length})</summary>
        <p className={muted}>Matches use the source listing ID or URL. You can review each posting here. Maintenance keeps every copy.</p>
        <ol className="mt-2 max-h-64 space-y-2 overflow-y-auto">
          {preview.duplicates.map((group, i) => <li key={i} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
            <p className="mb-1 font-medium">Group {i + 1}</p>
            {group.map(job => <Link key={job.id} className="block break-words py-1 text-indigo-700 underline dark:text-indigo-300"
              to={'/jobs/' + job.id}>{job.title} · {job.source} · {job.id.slice(-6)}</Link>)}
          </li>)}
        </ol>
      </details>
      {!!preview.examples.length && <details className="text-sm">
        <summary className="cursor-pointer font-medium">Preview extracted keywords ({preview.examples.length})</summary>
        {preview.examples.map((item, i) => <div key={i} className="mt-2 break-words rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
          <p className="font-semibold">{item.title}</p>
          <p className={muted}>Before · {item.before.join(' · ') || 'None'}</p>
          <p>After · {item.after.join(' · ') || 'None'}</p>
        </div>)}
      </details>}
      {maintenanceActions.some(key => preview.counts[key]) ? <>
        <fieldset disabled={!!busy} className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
          <legend className="pr-2 text-sm font-semibold">Choose changes to apply</legend>
          {maintenanceActions.map(key => preview.counts[key] > 0 && <label key={key} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={selected.includes(key)}
              onChange={event => setSelected(event.target.checked ? [...selected, key] : selected.filter(item => item !== key))} />
            {labels[key]} ({preview.counts[key]} {key === 'archive' || key === 'version' ? 'report' : 'job'}{preview.counts[key] === 1 ? '' : 's'})
          </label>)}
        </fieldset>
        <p className={muted}>Refresh reads stored descriptions, including your edits. Archived reports stay stored and are excluded from new matches. A job can appear in more than one count.</p>
        <button type="button" className={button + ' bg-indigo-700 text-white hover:bg-indigo-800'} disabled={!selected.length || !!busy} onClick={apply}>
          {busy === 'apply' ? 'Applying changes…' : 'Apply selected changes'}
        </button>
      </> : <p role="status" className={muted}>Your job details and scoring records are up to date.</p>}
    </>}
  </section>;
}
