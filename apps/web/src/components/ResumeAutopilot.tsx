import { autopilotLimit, matchTarget, type AutopilotAction, type AutopilotProgress } from '@jobnavigator/shared';
import { AutopilotLog } from './AutopilotLog';

interface Props {
  progress?: AutopilotProgress;
  busy: boolean;
  edited: boolean;
  onCommand: (action: AutopilotAction | 'start' | 'restore') => void;
}

const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-800';
const primary = 'rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
const percent = (score: number | null) => score === null ? 'Unavailable' : score + '%';
const labels = {
  running: 'Running', paused: 'Paused', stopped: 'Stopped', target: 'Target reached',
  stalled: 'Best available', limit: 'Round limit', unscored: 'No score', failed: 'Interrupted',
};

export function ResumeAutopilot({ progress: p, busy, edited, onCommand }: Props) {
  const active = p?.status === 'running' || p?.status === 'paused';
  return <section aria-label="Resume Autopilot" className="space-y-3 rounded-xl border border-indigo-200 bg-white p-4 dark:border-indigo-900 dark:bg-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="flex flex-wrap items-center gap-2 font-semibold">Resume Autopilot
          {p && <span className="rounded-full bg-indigo-50 px-2 py-1 text-xs text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">
            {labels[p.status]}
          </span>}
        </h2>
        <p role="status" className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {edited ? 'You edited the saved result. The score below is for the saved version.'
            : p?.message ?? 'Let Ollama edit this draft and check each change against an ' + matchTarget + '% job match target.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {active ? <>
          {p.status === 'paused'
            ? <button className={primary} disabled={busy} onClick={() => onCommand('resume')}>Resume Autopilot</button>
            : <button className={button} disabled={busy} onClick={() => onCommand('pause')}>Pause</button>}
          <button className={button} disabled={busy} onClick={() => onCommand('stop')}>Stop Autopilot</button>
        </> : <>
          {edited && <button className={button} disabled={busy} onClick={() => onCommand('restore')}>Restore best version</button>}
          {(!p || edited || p.status !== 'target') && <button className={primary} disabled={busy} onClick={() => onCommand('start')}>
            {p ? 'Run Autopilot again' : 'Start Autopilot'}
          </button>}
        </>}
      </div>
    </div>
    {p && <>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm tabular-nums">
        <span className="font-semibold">Best match <strong className="text-2xl">{percent(p.score)}</strong></span>
        {p.originalScore !== undefined && <span>Original match {percent(p.originalScore)}</span>}
        <span>Draft started at {percent(p.initialScore)}</span><span>Target {matchTarget}%</span>
        <span>{p.history.length} of {autopilotLimit} rounds complete</span>
      </div>
      {p.score !== null && <div className="relative h-2 rounded-full bg-slate-100 dark:bg-slate-700" role="progressbar"
        aria-label="Best job match" aria-valuenow={p.score} aria-valuemin={0} aria-valuemax={100}>
        <div className={'h-full rounded-full transition-all ' + (p.score >= matchTarget ? 'bg-emerald-600' : 'bg-indigo-600')} style={{ width: p.score + '%' }} />
        <span className="absolute -top-1 h-4 w-0.5 bg-slate-900 dark:bg-white" style={{ left: matchTarget + '%' }} />
      </div>}
      {active && p.focus.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm">Missing terms in {p.section}
        {p.focus.map(term => <span key={term} className="rounded-md bg-indigo-50 px-2 py-1 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100">{term}</span>)}
      </div>}
      <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-600 dark:text-slate-300">
        <span>JobNavigator estimate · {active ? 'Edits save automatically. You can leave this tab.'
          : 'No automatic edits are running. The resume watcher lists any remaining issues for your review.'}</span>
        {!p.activity?.length && !!p.history.length && <details>
          <summary className="cursor-pointer">Round history</summary>
          <ol className="mt-2 space-y-1">{p.history.map((step, index) => <li key={index}>
            {index + 1}. <span className="capitalize">{step.section}</span> · {step.edits ? 'Updated' : 'Kept previous draft'} · {step.score}%
          </li>)}</ol>
        </details>}
      </div>
      {p.activity && <AutopilotLog key={p.id} events={p.activity} running={p.status === 'running'} />}
    </>}
  </section>;
}
