import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ApplicationRunAction, ApplicationRunStep, ApplicationRunView } from '@jobnavigator/shared';
import { applicationError, controlApplicationRun, getApplicationRun, getApplicantProfile, saveJobDescription } from '@/lib/api';
import { DocumentPreview } from '@/components/TemplatePreview';
import { ApplicationKeywords } from '@/components/ApplicationKeywords';
import { useTabActive } from '@/layout/WorkspaceTabs';

const panel = 'layer-panel p-4 sm:p-6';
const text = 'text-sm leading-6 text-slate-600 dark:text-slate-300';
const link = 'text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300';
const button = 'rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-slate-700';
const primary = 'rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const field = 'mt-1.5 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm font-normal dark:border-slate-600 dark:bg-slate-950';
const stages: Record<ApplicationRunStep, string> = {
  check: 'Check posting', optimize: 'Tailor resume', letter: 'Prepare letter', review: 'Review', export: 'Export', handoff: 'Finish',
};
const percent = (value?: number | null) => value == null ? 'Unscored' : value + '%';

function Match({ run }: { run: ApplicationRunView }) {
  if (!run.tailored) return null;
  const keywords = run.tailored.keywords;
  const gaps = keywords.filter(term => term.category !== 'preferred' && !term.matched);
  const upload = run.original?.keywords.filter(k => k.uploadOnly && !keywords.some(item =>
    item.matched && k.terms.includes(item.matched))).map(k => k.matched ?? k.keyword);
  return <section className={panel + ' space-y-3'}>
    <dl className="grid grid-cols-3 gap-3">
      {([
        ['Original match', run.original?.score], ['Draft match', run.tailored.score], ['Resume quality', run.quality?.score],
      ] as const).map(([label, score]) => <div key={label} className="min-w-0">
        <dt className="text-xs font-medium text-slate-600 dark:text-slate-400 sm:text-sm">{label}</dt>
        <dd className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{percent(score)}</dd>
      </div>)}
    </dl>
    {run.optimizerMessage && <p className={text}>{run.optimizerMessage}</p>}
    {gaps.length > 0 && <p className="text-sm text-amber-800 dark:text-amber-300">
      <strong>Missing from draft</strong> · {gaps.map(item => item.keyword).join(', ')}
    </p>}
    {!!upload?.length && <p className={text}>Found only in the original upload · {upload.join(', ')}. A section heading can count as a mention.</p>}
    <details>
      <summary className={'cursor-pointer ' + link}>Keywords and scoring</summary>
      <p className={text + ' mt-2'}>Original match uses the source selected in Jobs. Draft match counts the content in this draft.
        Resume quality measures completeness. These are internal estimates.</p>
      <ul className="mt-3 flex flex-wrap gap-2">
        {keywords.map(k => <li key={k.keyword} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs dark:bg-slate-800">
          <strong>{k.keyword}</strong> · {k.category} · {k.applied ? 'in work' : k.matched ? 'in skills' : k.summary ? 'summary only' : 'missing'}
        </li>)}
      </ul>
      {run.quality?.parts.flatMap(part => part.gaps).map((gap, i) => <p className={text} key={i}>{gap}</p>)}
    </details>
  </section>;
}

type Send = (action: ApplicationRunAction) => void;
function Review({ run, send, busy }: { run: ApplicationRunView; send: Send; busy: boolean }) {
  const review = run.review!;
  const [answers, setAnswers] = useState(review.questions.map(q => q.answer));
  const [suggestions, setSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!review.questions.some(q => !q.answer)) return;
    let active = true;
    const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\?$/, '');
    void getApplicantProfile().then(profile => {
      if (!active || !profile?.qaBank) return;
      setSuggestions(review.questions.map(({ question }) => {
        const matches = profile.qaBank!.filter(item => key(item.question) === key(question));
        return matches.length === 1 ? matches[0].answer : '';
      }));
    }).catch(() => { /* Saved answers are optional. Manual answers still work offline. */ });
    return () => { active = false; };
  }, [review.questions]);
  const [additional, setAdditional] = useState(review.additional);
  const [summary, setSummary] = useState(review.summary);
  const [pendingKeywords, setPendingKeywords] = useState(false);
  const [includeLetter, setIncludeLetter] = useState(!!review.letterHtml);
  const [format, setFormat] = useState<'pdf' | 'docx'>('pdf');
  const [tab, setTab] = useState<'resume' | 'letter' | 'changes'>('resume');
  const remaining = answers.filter(a => !a.trim()).length;
  const edited = summary !== review.summary;
  const save = (useOriginal: boolean) => send({ action: 'edit', revision: run.revision, summary, useOriginal, answers, additional });

  return <>
    <ApplicationKeywords run={run} disabled={busy || edited} onPending={setPendingKeywords}
      onApply={addition => send({ action: 'addKeywords', revision: run.revision, ...addition, confirmed: true, answers, additional })}
      onUndo={() => send({ action: 'undoKeywords', revision: run.revision, answers, additional })} />
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(320px,1fr)]">
      <section className={panel + ' min-w-0 space-y-4'}>
        <div className="flex flex-wrap gap-2">
          {(['resume', 'letter', 'changes'] as const).map(key => key === 'letter' && !review.letterHtml ? null :
            <button type="button" key={key} aria-pressed={tab === key} className={button + (tab === key
              ? ' bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200' : '')} onClick={() => setTab(key)}>
              {key === 'resume' ? 'Resume' : key === 'letter' ? 'Cover letter' : 'Changes (' + review.changes.length + ')'}
            </button>)}
        </div>
        {tab === 'changes' ? <div className="space-y-4">
          {!review.changes.length && <p className={text}>The resume retains the parsed source wording.</p>}
          {review.changes.map(change => <div key={change.field} className="space-y-1 break-words text-sm">
            <p className="font-semibold capitalize">{change.section}</p>
            {change.original && <del className="block whitespace-pre-line text-slate-500">{change.original}</del>}
            <ins className="block whitespace-pre-line text-emerald-700 no-underline dark:text-emerald-300">{change.proposed}</ins>
          </div>)}
        </div> : <DocumentPreview title={tab === 'resume' ? 'Resume preview' : 'Cover letter preview'}
          html={tab === 'resume' ? review.resumeHtml : review.letterHtml!} />}
        {review.warnings.map(warning => <p key={warning} className="text-sm text-amber-800 dark:text-amber-300">{warning}</p>)}
        <details>
          <summary className={'cursor-pointer ' + link}>Adjust resume wording</summary>
          <label className="mt-4 block text-sm font-semibold">Summary
            <textarea className={field} disabled={pendingKeywords} rows={5} maxLength={5000} value={summary} onChange={e => setSummary(e.target.value)} />
          </label>
          <p className={text}>You can add details that were missing from your upload. Check that your edits are accurate before saving.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button disabled={busy || !edited} className={button} onClick={() => save(review.useOriginal)}>Update summary</button>
            <button disabled={busy || edited || pendingKeywords || !!review.additions?.length} className={button} onClick={() => save(!review.useOriginal)}>
              {review.useOriginal ? 'Use tailored wording' : 'Use original wording'}
            </button>
          </div>
        </details>
      </section>
      <div className="space-y-4">
        <section className={panel + ' space-y-4'}>
          <div><h2 className="font-semibold">Application answers</h2>
            <p className={text + ' break-words'}>{[review.contact.name, review.contact.email, review.contact.phone].filter(Boolean).join(' · ')}</p>
          </div>
          {review.questions.map(({ question }, i) => <div key={question}>
            <label className="block text-sm font-medium">{question}
              <textarea required className={field} maxLength={2000} rows={2} value={answers[i]} onChange={e =>
                setAnswers(answers.map((value, index) => index === i ? e.target.value : value))} />
            </label>
            {!answers[i] && suggestions[i] && <button className={link}
              onClick={() => setAnswers(answers.map((value, index) => index === i ? suggestions[i] : value))}>Use saved answer</button>}
          </div>)}
          <label className="block text-sm font-medium">Additional questions and answers
            <textarea className={field} rows={3} maxLength={8000} value={additional} onChange={e => setAdditional(e.target.value)} />
          </label>
          <p className={text}>Check the employer form for any further questions. Personal decisions need your answer.</p>
          <button disabled={busy || edited || pendingKeywords} className={button} onClick={() => save(review.useOriginal)}>Save answers</button>
        </section>
        <section className={panel + ' space-y-4'}>
          <h2 className="font-semibold">Approve package</h2>
          {review.letterHtml && <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeLetter} onChange={event => setIncludeLetter(event.target.checked)} /> Include cover letter
          </label>}
          <label className="block text-sm font-medium">File format
            <select className={field} value={format} onChange={event => setFormat(event.target.value === 'docx' ? 'docx' : 'pdf')}>
              <option value="pdf">PDF</option><option value="docx">Word (.docx)</option>
            </select>
          </label>
          <p className={text}>Approval exports the selected files and saves the answers for {run.company || 'this position'}.
            You attach the files and submit on the employer site.</p>
          {!!remaining && <p className="text-sm font-medium">{remaining} unanswered {remaining === 1 ? 'question' : 'questions'}</p>}
          {edited && <p className="text-sm font-medium">Update the summary to preview your edits before approving.</p>}
          {pendingKeywords && <p className="text-sm font-medium">Apply or clear your keyword selection before approving.</p>}
          <button className={primary + ' w-full'} disabled={busy || !!remaining || edited || pendingKeywords}
            onClick={() => send({ action: 'approve', revision: run.revision, answers, additional, includeLetter, format })}>
            Approve and export {format.toUpperCase()}
          </button>
        </section>
      </div>
    </div>
  </>;
}

export function ApplicationAutopilot() {
  const { runId = '' } = useParams();
  const active = useTabActive();
  const navigate = useNavigate();
  const [run, setRun] = useState<ApplicationRunView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [description, setDescription] = useState('');

  useEffect(() => {
    if (!active || busy) return;
    let live = true;
    let timer: number;
    const refresh = async () => {
      try {
        const next = await getApplicationRun(runId);
        if (!live) return;
        setRun(next);
        if (['running', 'finalizing'].includes(next.status)) timer = window.setTimeout(refresh, 2200);
      } catch (err) {
        if (live) setError(applicationError(err));
      }
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [runId, active, busy, reload]);

  useEffect(() => {
    if (active && run?.status === 'ready') navigate('/applications/' + run.jobId, { replace: true });
  }, [run, navigate, active]);

  const send = async (action: ApplicationRunAction) => {
    setBusy(true);
    setError('');
    setConfirmCancel(false);
    try {
      if (run?.status === 'needs_input' && action.action === 'retry' && description.trim()) {
        await saveJobDescription(run.jobId, description.trim());
        setDescription('');
      }
      setRun(await controlApplicationRun(runId, action));
    }
    catch (err) { setError(applicationError(err)); }
    finally { setBusy(false); }
  };
  const control = (action: 'retry' | 'pause' | 'resume' | 'skipLetter' | 'cancel', label: string) =>
    <button className={button} disabled={busy} onClick={() => void send({ action, revision: run!.revision })}>{label}</button>;
  const running = run && ['running', 'finalizing'].includes(run.status);

  return <div className="mx-auto max-w-6xl space-y-5 pb-8">
    <Link to="/applications" className={link}>← All applications</Link>
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-50 p-4 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
      {error}<button className={button} onClick={() => { setError(''); setReload(v => v + 1); }}>Reload</button>
    </div>}
    {!run && !error && <p role="status">Loading application…</p>}
    {run && <>
      <header>
        <p className="mb-1 text-xs font-semibold uppercase tracking-widest text-indigo-700 dark:text-indigo-300">Application Autopilot</p>
        <h1 className="workspace-heading">{run.title}</h1>
        <p className={text}>{[run.company, run.sourceName, run.assisted ? 'Assisted form' : 'Manual submission'].filter(Boolean).join(' · ')}</p>
        {run.destination ? <a className={link + ' break-all'} target="_blank" rel="noreferrer" href={run.destination}>{run.destination} ↗</a>
          : <p className={text}>This posting has no saved application link. Check the employer’s instructions.</p>}
      </header>
      <section className={panel + ' space-y-4'}>
        <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {Object.entries(stages).map(([key, name], i) => <li key={key} aria-current={run.step === key ? 'step' : undefined}
            className={'border-t-4 pt-2 text-xs sm:text-sm ' + (run.step === key ? 'border-indigo-500 font-semibold'
              : i < Object.keys(stages).indexOf(run.step) ? 'border-emerald-500' : 'border-slate-200 text-slate-500 dark:border-slate-700')}>
            {name}
          </li>)}
        </ol>
        <p role="status" className="text-sm font-medium">{run.message}</p>
        {running && <p className={text}>You can leave this page. Keep the local worker running and return through Applications.</p>}
        {run.status === 'running' && run.revision === 0 && Date.now() - Date.parse(run.updatedAt) > 30_000 &&
          <p className={text}>Still waiting for a worker. If you started the API and web app separately, run <code>npm run worker</code> from the project folder.</p>}
        {run.status === 'needs_input' && <label className="block text-sm font-medium">
          Paste the complete job description to update this posting
          <textarea className={field} rows={6} maxLength={50_000} value={description} onChange={e => setDescription(e.target.value)} />
        </label>}
        <div className="flex flex-wrap items-center gap-2">
          {run.status === 'running' && control('pause', 'Pause')}
          {run.status === 'paused' && control('resume', 'Resume')}
          {['failed', 'needs_input'].includes(run.status) && control('retry', description.trim() ? 'Save description and continue' : 'Retry')}
          {run.status === 'failed' && run.step === 'letter' && control('skipLetter', 'Continue without letter')}
          {run.status === 'blocked' && <Link className={link} to={'/applications/' + run.jobId}>View application</Link>}
          <Link className={link} to={'/jobs/' + run.jobId}>{run.status === 'needs_input' ? 'Add complete description in Jobs' : 'View posting in Jobs'}</Link>
          {!['finalizing', 'ready', 'cancelled', 'blocked'].includes(run.status) && (confirmCancel ?
            <><button className={button} onClick={() => setConfirmCancel(false)}>Keep preparing</button>
              {control('cancel', 'Discard this package')}</> :
            <button className="ml-auto text-sm text-slate-500 hover:underline dark:text-slate-400" onClick={() => setConfirmCancel(true)}>Cancel preparation</button>)}
        </div>
        <details>
          <summary className={'cursor-pointer ' + link}>Activity ({run.events.length})</summary>
          <ol className={text + ' mt-2'}>{[...run.events].reverse().map((event, i) =>
            <li key={i}><time className="mr-2 tabular-nums">{new Date(event.at).toLocaleTimeString()}</time>{event.message}</li>)}</ol>
        </details>
      </section>
      <Match run={run} />
      {run.review && <Review run={run} key={run.revision} busy={busy} send={send} />}
    </>}
  </div>;
}
