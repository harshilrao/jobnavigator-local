import { useMemo, useState } from 'react';
import { scanAutoResume, type SummaryContext, type ResumeWatch, type WatchSection } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';
import { resumeReviewSections } from './resumeReviewSections';

const panel = 'rounded-xl border border-indigo-200 bg-white p-4 text-left dark:border-indigo-900 dark:bg-slate-900';
const muted = 'text-sm text-slate-600 dark:text-slate-300';

export function LiveResumeWatcher({ watch }: { watch?: ResumeWatch }) {
  return <div className={panel + ' mx-auto mt-5 max-w-xl space-y-2'}>
    <h3 className="font-semibold">Resume watcher · Live</h3>
    {watch ? <>
      <p className={muted}>Checked · {watch.checked.join(' · ')}</p>
      {watch.before && <p className={muted + ' break-words'}>Before · {watch.before}</p>}
      {watch.excerpt && <blockquote className="break-words border-l-2 border-indigo-400 pl-3 text-sm">Draft · {watch.excerpt}</blockquote>}
      <p className="text-sm">{watch.findings.length ? watch.findings.length + ' items to review so far' : 'No issues flagged so far'}</p>
      {watch.findings.slice(-2).map((item, index) => <p className={muted} key={index}>{item.section} · {item.message}</p>)}
    </> : <p className={muted}>Checks will appear as each section is ready.</p>}
  </div>;
}

export function AutoResumeWatcher({ draft, terms, edit, context }: {
  context?: SummaryContext;
  draft: CanonicalResume; terms: string[]; edit: (section: WatchSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState(0);
  const findings = useMemo(() => scanAutoResume(draft, terms, undefined, undefined, context), [draft, terms, context, run]);
  const errors = findings.filter(item => item.level === 'error').length;
  return <section aria-label="Resume watcher" className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="font-semibold">Resume watcher</h2>
        <p className={muted} role="status">{findings.length
          ? errors + ' errors · ' + (findings.length - errors) + ' to review'
          : 'No issues detected by these checks. Verify facts and layout before approving.'}</p>
      </div>
      <button type="button" className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-medium text-white"
        onClick={() => { setRun(value => value + 1); setOpen(true); }}>Auto detect errors</button>
    </div>
    {open && <div className="mt-3 space-y-3">
      <p className={muted} role="status">Scan {run} complete. Results update as you edit.</p>
      <ul className="space-y-2">
        {resumeReviewSections.map(({ id, label }) => {
          const items = findings.filter(item => item.section === id);
          if (!items.length) return null;
          return <li className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800" key={id}>
            <button type="button" className="font-medium text-indigo-700 underline dark:text-indigo-300"
              onClick={() => { setOpen(false); edit(items[0].section); }}>Edit {label}</button>
            {items.map(({ message, level }) => <p key={message} className="mt-1 text-sm">
              <strong>{level === 'error' ? 'Error' : 'Review'}</strong> · {message}
            </p>)}
          </li>;
        })}
      </ul>
      <button type="button" className="text-sm underline" onClick={() => setOpen(false)}>Hide results</button>
    </div>}
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer">What the watcher checks</summary>
      <p className="mt-2"><a href="https://www.jobbank.gc.ca/findajob/resources/write-good-resume" target="_blank" rel="noreferrer" className="underline">Canada Job Bank guidance</a> informs suggestions about personal pronouns, action verbs and keeping each entry to seven bullets or fewer.</p>
      <p className="mt-2">App checks cover contact details, date order, placeholders, repeated contributions, skills and job terms. Summary checks flag dropped job terms, missing selections, repeated wording, skill-specific tenure and keyword lists. Three sentences and 45–65 words are editing targets. Review flags need your judgment.</p>
    </details>
  </section>;
}
