import { useEffect, useState } from 'react';
import type { AutopilotEvent } from '@jobnavigator/shared';

const labels: Record<AutopilotEvent['kind'], string> = {
  started: 'Started', scan: 'Check', queued: 'Queued', request: 'Request', retry: 'Retry',
  accepted: 'Applied', skipped: 'Skipped', round: 'Result', paused: 'Paused', resumed: 'Resumed',
  stopped: 'Stopped', finished: 'Finished', failed: 'Failed',
};
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const label = (entry: AutopilotEvent) => (entry.round ? 'Round ' + entry.round + ' · ' : '') + labels[entry.kind];

function downloadLog(events: AutopilotEvent[]) {
  const lines = events.map(entry => [entry.at, label(entry), entry.message.replace(/[\r\n\t]+/g, ' ')].join('  '));
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'autopilot-' + events[0].at.replace(/[:.]/g, '-') + '.txt';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Waiting({ since }: { since: string }) {
  const elapsed = () => Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000));
  const [seconds, setSeconds] = useState(elapsed);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(elapsed()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  return <span className="text-indigo-700 tabular-nums dark:text-indigo-300">Waiting for Ollama · {seconds}s</span>;
}

export function AutopilotLog({ events, running = false }: { events: AutopilotEvent[]; running?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const last = events.at(-1);
  if (!last) return null;
  const rows = events.slice(expanded ? 0 : -4).reverse();
  return <section aria-label="Autopilot activity log" className="min-w-0 space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h3 className="font-semibold">Activity log</h3>
      {running && (last.kind === 'request' || last.kind === 'retry') && <Waiting key={last.at} since={last.at} />}
      <div className="ml-auto flex flex-wrap gap-4 text-indigo-700 dark:text-indigo-300">
        {events.length > 4 && <button type="button" aria-expanded={expanded} className="font-medium hover:underline"
          onClick={() => setExpanded(value => !value)}>{expanded ? 'Show latest' : 'Show all (' + events.length + ')'}</button>}
        <button type="button" className="font-medium hover:underline" onClick={() => downloadLog(events)}>Download log</button>
      </div>
    </div>
    <ol className="max-h-72 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-700" aria-label="Latest activity first">
      {rows.map((entry, index) => <li key={events.length - index}
        className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 py-1.5 sm:grid-cols-[auto_9rem_1fr]">
        <time dateTime={entry.at} title={new Date(entry.at).toLocaleString()} className="text-xs leading-5 tabular-nums text-slate-500 dark:text-slate-400">
          {clock.format(new Date(entry.at))}
        </time>
        <span className={'font-medium ' + (entry.kind === 'accepted' ? 'text-emerald-700 dark:text-emerald-300'
          : entry.kind === 'failed' ? 'text-red-700 dark:text-red-300' : '')}>{label(entry)}</span>
        <span className="col-span-2 min-w-0 break-words sm:col-span-1">{entry.message}</span>
      </li>)}
    </ol>
  </section>;
}
