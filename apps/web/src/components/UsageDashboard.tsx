import { useEffect, useState } from 'react';
import { usageUrl, type UsageSummary } from '@jobnavigator/shared';
import { getUsage } from '@/lib/api';
import { useTabActive } from '@/layout/WorkspaceTabs';

const number = new Intl.NumberFormat();
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const muted = 'text-xs text-slate-500 dark:text-slate-400';
const control = 'rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const columns = 'whitespace-nowrap px-3 py-2 text-right first:text-left';
const label = (provider: string) => ({ chatgpt: 'ChatGPT plan', fcc: 'FCC', ollama: 'Ollama' }[provider] ?? provider);

function Activity({ data }: { data: UsageSummary }) {
  const max = Math.max(1, ...data.daily.map(row => row.calls));
  const values = Array.from({ length: data.days }, (_, i) => {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - data.days + i + 1);
    const key = day.toISOString().slice(0, 10);
    return { key, calls: data.daily.find(d => d._id === key)?.calls ?? 0 };
  });
  return <figure className="min-w-0 rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-900/60">
    <figcaption className={muted}>Requests per day · UTC</figcaption>
    <div className="mt-2 flex h-14 items-end gap-0.5" role="img" aria-label={values.map(v => v.key + ' · ' + v.calls).join(', ')}>
      {values.map(({ key, calls }) => <div key={key} title={key + ' · ' + calls + ' requests'}
        className={'flex-1 rounded-t-sm ' + (calls ? 'bg-indigo-500' : 'bg-slate-300 dark:bg-slate-600')}
        style={{ height: Math.max(4, 100 * calls / max) + '%' }} />)}
    </div>
    <div className={'mt-1 flex justify-between ' + muted}><span>{values[0].key.slice(5)}</span><span>Today</span></div>
  </figure>;
}

export function UsageDashboard() {
  const [days, setDays] = useState(7);
  const [version, setVersion] = useState(0);
  const [summary, setSummary] = useState<UsageSummary>();
  const [error, setError] = useState(false);
  const visible = useTabActive();
  useEffect(() => {
    if (!visible) return;
    const stop = new AbortController();
    setError(false);
    setSummary(undefined);
    getUsage(days, stop.signal).then(value => { if (!stop.signal.aborted) setSummary(value); })
      .catch(() => { if (!stop.signal.aborted) setError(true); });
    return () => stop.abort();
  }, [days, version, visible]);
  const t = summary?.totals;
  return <section className="layer-panel min-w-0 space-y-4 p-5" aria-label="AI usage and cost">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">AI usage and cost</h2>
      <div className="flex items-center gap-2">
        <select aria-label="Usage period" className={control} value={days} onChange={e => setDays(Number(e.target.value))}>
          {[1, 7, 30, 90].map(n => <option key={n} value={n}>{n === 1 ? 'Today' : 'Last ' + n + ' days'}</option>)}
        </select>
        <button className={control} onClick={() => setVersion(n => n + 1)}>Refresh</button>
      </div>
    </div>
    {error ? <p role="alert">Usage could not be loaded. Refresh to retry.</p>
      : !summary ? <p role="status">Loading usage…</p>
      : !t ? <p className="text-sm">No AI requests in this period. Generate a draft to see activity.</p>
      : <>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div><div className={muted}>Generation requests</div><strong className="text-2xl">{number.format(t.calls)}</strong>
            <p className={muted}>{t.fallbacks} fallback calls · {t.failures} failed requests</p></div>
          <div><div className={muted}>Reported tokens</div><strong className="text-2xl">{t.calls === t.unmetered ? '—' : number.format(t.input + t.output)}</strong>
            <p className={muted}>{number.format(t.input)} in · {number.format(t.output)} out · {number.format(t.cached)} cached</p></div>
          <div><div className={muted}>Estimated cost · USD</div><strong className="text-2xl">{t.calls === t.unpriced ? 'Unknown' : usd.format(t.usd)}</strong>
            <p className={muted}>{t.unpriced} unpriced · {t.unmetered} missing token counts</p></div>
          {days > 1 ? <Activity data={summary} /> : <div><div className={muted}>Average response time</div>
            <strong className="text-2xl">{(t.latency / 1000).toFixed(1)} s</strong></div>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-slate-50 dark:bg-slate-800"><tr>{['Provider and model', 'Calls', 'Input', 'Output', 'Avg time', 'Est. USD'].map(h =>
              <th key={h} className={columns}>{h}</th>)}</tr></thead>
            <tbody>{summary.models.map(m => <tr className="border-b border-slate-100 dark:border-slate-700" key={m.provider + '/' + m.model}>
              <td className={columns}>{label(m.provider)}<div className={muted}>{m.model}</div></td>
              <td className={columns}>{m.calls}</td>
              <td className={columns}>{m.calls === m.unmetered ? '—' : number.format(m.input)}</td>
              <td className={columns}>{m.calls === m.unmetered ? '—' : number.format(m.output)}</td>
              <td className={columns}>{(m.latency / 1000).toFixed(1)} s</td>
              <td className={columns}>{m.calls === m.unpriced ? '—' : usd.format(m.usd)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <details><summary className="cursor-pointer text-sm font-medium">Recent requests ({summary.recent.length})</summary>
          <ul className="mt-3 divide-y dark:divide-slate-700">{summary.recent.map((r, i) =>
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0 break-all"><strong>{r.feature}</strong> · {label(r.provider)} · {r.model}
                <p className={muted}>{new Date(r.at).toLocaleString()} · {(r.durationMs / 1000).toFixed(1)} s{r.requested !== r.model && ' · requested ' + r.requested}</p>
              </div>
              <span>{r.fallback && 'Fallback · '}{r.success ? 'Completed' : 'Failed'} · {r.usd == null ? 'Unpriced' : usd.format(r.usd)}</span>
            </li>)}</ul>
        </details>
      </>}
    <p className={muted}>Estimates cover priced calls only. Local Ollama calls count as $0. ChatGPT allowance and credits are tracked separately.{' '}
      <a className="text-indigo-600 underline dark:text-indigo-300" href={usageUrl} target="_blank" rel="noreferrer">Manage ChatGPT usage</a></p>
  </section>;
}
