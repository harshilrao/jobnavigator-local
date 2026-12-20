import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { matchTarget, type ApplicationRunAction, type ApplicationRunStep, type ApplicationRunView } from '@jobnavigator/shared';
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
  check: 'Check posting', reference: 'Write example', compare: 'Compare', confirm: 'Confirm skills', optimize: 'Tailor resume',
  letter: 'Prepare letter', review: 'Review', export: 'Export', handoff: 'Finish',
};
const percent = (value?: number | null) => value == null ? 'Unscored' : value + '%';

function Match({ run }: { run: ApplicationRunView }) {
  if (!run.tailored) return null;
  const keywords = run.tailored.keywords;
  const coverage = run.coverage;
  const gaps = keywords.filter(term => term.category !== 'preferred' && !term.matched);
  const upload = run.original?.keywords.filter(k => k.uploadOnly && !keywords.some(item =>
    item.matched && k.terms.includes(item.matched))).map(k => k.matched ?? k.keyword);
  return <section className={panel + ' space-y-3'}>
    {coverage && <div className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-700">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="font-semibold">Supported keyword coverage</h2>
        <span className="text-sm">Target {matchTarget}%</span>
      </div>
      {coverage.percent == null ? <p className={text}>No required or core keyword groups detected.</p> : <>
        <p className={text}><strong className="mr-2 text-xl tabular-nums">{percent(coverage.percent)}</strong>
          {coverage.covered} of {coverage.total} required and core groups · {coverage.needed
            ? coverage.needed + ' more to reach the target' : 'Target reached'}</p>
        <div role="progressbar" aria-label="Supported keyword coverage" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={coverage.percent} className="relative h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
          <div className={coverage.needed ? 'h-full bg-indigo-500' : 'h-full bg-emerald-600'} style={{ width: percent(coverage.percent) }} />
          <div className="absolute inset-y-0 w-0.5 bg-slate-900 dark:bg-white" style={{ left: percent(matchTarget) }} />
        </div>
      </>}
      <p className={text}>Counts skills in the draft supported by your base or your confirmations. Alternatives count once.
        Preferred groups · {coverage.preferred.covered} of {coverage.preferred.total}.</p>
      {!!coverage.requiredMissing.length && <p className="text-sm text-amber-800 dark:text-amber-300">
        <strong>Required skills still open</strong> · {coverage.requiredMissing.join(', ')}
      </p>}
      {!!run.eligibility?.length && <p className={text}><strong>Check eligibility separately</strong> · {run.eligibility.join(' · ')}</p>}
    </div>}
    <dl className="grid grid-cols-3 gap-3">
      {([
        ['Original match', run.original?.score], ['Draft match', run.tailored.score], ['Resume quality', run.quality?.score],
      ] as const).map(([label, score]) => <div key={label} className="min-w-0">
        <dt className="text-xs font-medium text-slate-600 dark:text-slate-400 sm:text-sm">{label}</dt>
        <dd className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{percent(score)}</dd>
      </div>)}
    </dl>
    {run.optimizerMessage && <p className={text}>{run.optimizerMessage}</p>}
    {(coverage ? coverage.missing.length > coverage.requiredMissing.length : gaps.length > 0) && <p className="text-sm text-amber-800 dark:text-amber-300">
      <strong>{coverage ? 'Core gaps' : 'Missing from draft'}</strong> · {coverage
        ? coverage.missing.filter(k => !coverage.requiredMissing.includes(k)).join(', ') : gaps.map(item => item.keyword).join(', ')}
    </p>}
    {!!upload?.length && <p className={text}>Found only in the original upload · {upload.join(', ')}. A section heading can count as a mention.</p>}
    <details>
      <summary className={'cursor-pointer ' + link}>Keywords and scoring</summary>
      <p className={text + ' mt-2'}>Original match uses the source selected in Jobs. Draft match weights skills, work, projects, summary and preferred terms.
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
function Comparison({ run }: { run: ApplicationRunView }) {
  const comparison = run.review?.comparison;
  if (!comparison?.passes.length) return null;
  return <details className={panel + ' space-y-4'}>
    <summary className={'cursor-pointer ' + link}>Illustrative resume and comparison</summary>
    <p className={text}>The writer created this example from the posting and your role titles. It can include hypothetical experience.
      Only the application draft goes into your score, cover letter and export.</p>
    {comparison.passes.map(({ reference, findings }, index) => <div key={index} className="space-y-3 break-words text-sm">
      <h3 className="font-semibold">{index ? 'Focused revision' : 'Illustrative resume'}</h3>
      <p>{reference.summary}</p>
      <p>{reference.skills.join(' · ')}</p>
      {reference.sections.map(section => <div key={section.id}>
        <h4 className="font-semibold">{section.title} <span className={text}>· {section.id.startsWith('projects:') ? 'Project' : 'Role'} {Number(section.id.split(':')[1]) + 1}</span></h4>
        <ul className="ml-5 list-disc">{section.bullets.map(b => <li key={b}>{b}</li>)}</ul>
      </div>)}
      {findings && <div className="space-y-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
        <h4 className="font-semibold">Reviewer decisions</h4>
        {findings.filter(f => f.applied).map((f, i) => <p key={i}>
          <strong>{f.decision === 'skill' ? 'Restored from upload' : 'Reworded'}</strong> · {f.quote} → {f.applied}
        </p>)}
        <p>Skills for confirmation · {[...new Set(findings.filter(f => f.decision === 'confirm').flatMap(f => f.terms))].join(', ') || 'None'}</p>
        <p>{findings.filter(f => f.decision === 'duplicate').length} duplicates · {findings.filter(f => f.decision === 'exclude').length} proposals left out</p>
      </div>}
    </div>)}
    {!!comparison.skipped?.length && <p className={text}>Skipped · {comparison.skipped.join(', ')}</p>}
  </details>;
}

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
    <Comparison run={run} />
    {run.step === 'review' && (!review.comparison || review.comparison.fallback) &&
      <button className={button} disabled={busy || edited || pendingKeywords}
        onClick={() => send({ action: 'compare', revision: run.revision, answers, additional })}>
        {review.comparison ? 'Retry resume comparison' : 'Compare with an illustrative resume'}
      </button>}
    <ApplicationKeywords run={run} disabled={busy || edited} onPending={setPendingKeywords}
      onApply={addition => send({ action: 'addKeywords', revision: run.revision, ...addition, confirmed: true, answers, additional })}
      onUndo={() => send({ action: 'undoKeywords', revision: run.revision, answers, additional })} />
    {run.step === 'confirm' ? <section className={panel + ' space-y-4'}>
      <button className={button} disabled={busy || pendingKeywords}
        onClick={() => send({ action: 'skipSuggestions', revision: run.revision, answers, additional })}>
        Skip suggestions and continue
      </button>
      <p className={text}>You can add other skills during final review. Your base resume stays unchanged.</p>
      <DocumentPreview title="Current resume" html={review.resumeHtml} />
    </section> : <>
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
    </>}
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
  const steps = Object.keys(stages).filter(key => run?.step === 'optimize'
    ? !['reference', 'compare', 'confirm'].includes(key) : key !== 'optimize') as ApplicationRunStep[];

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
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:flex">
          {steps.map((key, i) => <li key={key} aria-current={run.step === key ? 'step' : undefined}
            className={'flex-1 border-t-4 pt-2 text-xs sm:text-sm ' + (run.step === key ? 'border-indigo-500 font-semibold'
              : i < steps.indexOf(run.step) ? 'border-emerald-500' : 'border-slate-200 text-slate-500 dark:border-slate-700')}>
            {stages[key]}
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
