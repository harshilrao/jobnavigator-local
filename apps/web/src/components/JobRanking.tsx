import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { matchTarget } from '@jobnavigator/shared';
import { useTabActive } from '@/layout/WorkspaceTabs';
import { getCurrentUser, getDocuments, getJobs, rankJobs, type DocumentView, type JobFilter, type JobView } from '@/lib/api';

type Order = 'best' | 'matches' | 'newest';

export function useJobRanking(limit: number, sessionId?: string | null) {
  const active = useTabActive();
  const key = 'job-ranking:' + getCurrentUser()?.id;
  const [filter, setFilter] = useState<JobFilter>({ page: 1, limit, sort: 'createdAt', order: 'desc' });
  const [resumes, setResumes] = useState<DocumentView[]>([]);
  const [resumeId, setResumeId] = useState('');
  const [order, setOrder] = useState<Order>('best');
  const [ready, setReady] = useState(false);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [total, setTotal] = useState(0);
  const [matches, setMatches] = useState<number>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useRef<() => void>(() => {});
  const refresh = useCallback(() => reload.current(), []);

  // Scrape and Jobs can stay mounted in different workspace tabs.
  useEffect(() => {
    if (!active) { setReady(false); return; }
    let ignore = false;
    getDocuments().then(docs => {
      if (ignore) return;
      const uploads = docs.filter(d => d.documentType === 'resume' && d.textExtractionStatus === 'complete');
      const saved = localStorage.getItem(key);
      const mode = localStorage.getItem(key + ':order');
      const nextId = saved && (saved === 'persona' || uploads.some(d => d.id === saved)) ? saved : uploads[0]?.id ?? 'persona';
      const nextOrder = mode === 'matches' || mode === 'newest' ? mode : 'best';
      if (nextId !== resumeId || nextOrder !== order) setFilter(previous => ({ ...previous, page: 1 }));
      setResumes(uploads);
      setResumeId(nextId);
      setOrder(nextOrder);
    }).catch(() => {
      if (!ignore) { setResumeId(''); setResumes([]); }
    }).finally(() => { if (!ignore) setReady(true); });
    return () => { ignore = true; };
  }, [active, key]);

  useEffect(() => {
    if (!active || !ready || sessionId === null) return;
    let ignore = false;
    let busy = false;
    let queued = false;
    const base = order === 'newest' ? undefined : resumeId || undefined;
    const fetchPage = async () => {
      if (busy) { queued = true; return; }
      busy = true;
      setLoading(true);
      setError(null);
      try {
        const result = base || sessionId
          ? await rankJobs(filter, { resumeId: base, onlyMatches: order === 'matches', sessionId })
          : await getJobs(filter);
        if (ignore) return;
        if (filter.page > Math.max(1, result.totalPages)) {
          setFilter(previous => ({ ...previous, page: 1 }));
          return;
        }
        setJobs(result.jobs);
        setTotal(result.total);
        setMatches(result.matchCount);
        setNotice(result.matchUnavailable ?? '');
      } catch {
        if (!ignore) setError('Could not load jobs. Try refreshing the list.');
      } finally {
        busy = false;
        if (!ignore) {
          if (queued) { queued = false; void fetchPage(); }
          else setLoading(false);
        }
      }
    };
    reload.current = fetchPage;
    setJobs([]);
    setTotal(0);
    setMatches(undefined);
    setNotice('');
    void fetchPage();
    return () => { ignore = true; reload.current = () => {}; };
  }, [active, ready, filter, order, resumeId, sessionId]);

  function select(id: string, mode: Order) {
    localStorage.setItem(key, id);
    localStorage.setItem(key + ':order', mode);
    setResumeId(id);
    setOrder(mode);
    setFilter(previous => ({ ...previous, page: 1 }));
  }
  return { jobs, setJobs, total, loading, error, refresh, filter, setFilter, resumes, resumeId,
    order, matches, notice, select, ready, active, onlyMatches: order === 'matches' && !notice && !!resumeId };
}

type Ranking = ReturnType<typeof useJobRanking>;
const field = 'workspace-touch-target max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900';

export function RankingControls({ list }: { list: Ranking }) {
  return <div className="flex flex-wrap items-end gap-3">
    <label className="grid min-w-0 max-w-full gap-1 text-sm font-medium">Base resume
      <select className={field + ' sm:max-w-72'} value={list.resumeId} disabled={!list.ready}
        onChange={event => list.select(event.target.value, list.order === 'newest' ? 'best' : list.order)}>
        {list.resumes.map(doc => <option value={doc.id} key={doc.id}>{doc.originalFilename}</option>)}
        <option value="persona">My profile</option>
      </select>
    </label>
    <label className="grid gap-1 text-sm font-medium">Job order
      <select className={field} value={list.order} disabled={!list.ready}
        onChange={event => list.select(list.resumeId, event.target.value as Order)}>
        <option value="best">Best ATS match first</option>
        <option value="matches">{matchTarget}%+ only</option>
        <option value="newest">Newest first</option>
      </select>
    </label>
    {list.order !== 'newest' && <div className="max-w-lg pb-1 text-xs text-slate-600 dark:text-slate-300" role="status">
      {!list.ready ? 'Loading resumes…' : !list.resumeId || list.notice
        ? <>{list.notice || 'Cannot load your resumes.'} Showing newest jobs. <Link className="underline" to="/documents">Documents</Link></>
        : list.loading && list.matches === undefined ? 'Checking your base resume. A new upload may take a moment to read with Ollama…'
        : <>{list.matches !== undefined && <strong>{list.matches} at {matchTarget}% or higher · </strong>}
          JobNavigator estimates job fit before editing. Resume quality is scored separately.</>}
    </div>}
  </div>;
}

export function MatchBadge({ score, onOpen }: { score: JobView['atsScore']; onOpen: () => void }) {
  if (score === undefined) return null;
  if (score === null) return <span className="text-xs text-slate-500" title="Needs an open posting with a full description and scorable requirements">Unscored</span>;
  return <button type="button" onClick={event => { event.stopPropagation(); onOpen(); }}
    aria-label={score + '% ATS, view keywords and score breakdown'}
    className="inline-flex flex-wrap items-center gap-1.5 text-xs text-indigo-700 hover:underline dark:text-indigo-300">
    <span className={'workspace-status tabular-nums ' + (score >= matchTarget ? 'workspace-status-teal' : 'workspace-status-neutral')}>
      {score}% ATS
    </span>
    Keywords
  </button>;
}

export function JobPages({ list }: { list: Ranking }) {
  const pages = Math.ceil(list.total / list.filter.limit);
  if (pages < 2) return null;
  const move = (delta: number) => list.setFilter(prev => ({ ...prev, page: prev.page + delta }));
  return <nav aria-label="Job pages" className="flex items-center gap-2 text-xs">
    <button className={field + ' disabled:opacity-50'} disabled={list.filter.page === 1} onClick={() => move(-1)}>Previous</button>
    <span>{list.filter.page} of {pages}</span>
    <button className={field + ' disabled:opacity-50'} disabled={list.filter.page >= pages} onClick={() => move(1)}>Next</button>
  </nav>;
}
