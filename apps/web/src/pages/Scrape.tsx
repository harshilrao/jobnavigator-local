import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import locationCatalog from '@/lib/locationChoices.json';
import { JobPages, MatchBadge, RankingControls, useJobRanking } from '@/components/JobRanking';
import {
  getAdapters,
  createScrapeSession,
  cancelScrapeSession,
  listScrapeSessions,
  getScrapeSession,
  runScrapeSession,
  scrapeEventStream,
  getCurrentUser,
  type AdapterDescriptor,
  type ScrapeSession,
  type ScrapeSessionStatus,
  type ScrapeEvent,
  type StreamController,
} from '@/lib/api';

const POLL_INTERVAL_MS = 3000;

const SOURCE_LABELS: Record<string, string> = {
  linkedin: 'LinkedIn',
  indeed: 'Indeed',
  glassdoor: 'Glassdoor',
  zip_recruiter: 'ZipRecruiter',
  google: 'Google Jobs',
};

const TYPE_ICONS: Record<string, string> = {
  started: '🟢',
  source_started: '📡',
  job_discovered: '🔎',
  job_saved: '✅',
  job_skipped: '⏭️',
  progress: '⏳',
  warning: '⚠️',
  error: '❌',
  cancelled: '🛑',
  complete: '🏁',
};

/** Format elapsed milliseconds to human readable string */
function formatElapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

const COUNTRIES = [
  { code: 'USA', label: 'United States' },
  { code: 'CAN', label: 'Canada' },
  { code: 'IND', label: 'India' },
] as const;

const fieldClass = 'workspace-touch-target w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100';

export function Scrape() {
  const activeSessionKey = 'jn_active_scrape_session:' + getCurrentUser()?.id;
  const [adapters, setAdapters] = useState<AdapterDescriptor[]>([]);
  const [adaptersError, setAdaptersError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ScrapeSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(activeSessionKey);
    }
    return null;
  });
  const [activeSession, setActiveSession] = useState<ScrapeSession | null>(null);
  const [events, setEvents] = useState<ScrapeEvent[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Progress tracking
  const [elapsedMs, setElapsedMs] = useState(0);
  const [eta, setEta] = useState<string>('Calculating…');

  // Start-scrape form state.
  const [query, setQuery] = useState('');
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  
  const [region, setRegion] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState<typeof COUNTRIES[number]['code'] | ''>('');
  const [remote, setRemote] = useState(false);
  const [jobType, setJobType] = useState<'' | 'fulltime' | 'parttime' | 'contract' | 'internship' | 'temporary'>('');
  const [easyApply, setEasyApply] = useState(false);
  const [postedWithinHours, setPostedWithinHours] = useState<number | ''>('');
  const [radiusKm, setRadiusKm] = useState<number | ''>('');
  const [fetchDescription, setFetchDescription] = useState(true);
  const [excludeKeywords, setExcludeKeywords] = useState('');
  const [excludeCompanies, setExcludeCompanies] = useState('');

  const streamRef = useRef<StreamController | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const navigate = useNavigate();

  const live = useJobRanking(50, activeSessionId);
  const liveJobs = live.jobs;
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>();
  const refreshResults = live.refresh;
  useEffect(() => {
    if (activeSessionId && activeSession) refreshResults();
  }, [activeSessionId, activeSession?.totalSaved, activeSession?.status, refreshResults]);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const clearStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadAdapters = async () => {
    try {
      const data = await getAdapters();
      setAdapters(data.adapters);
      setAdaptersError(null);
    } catch (err) {
      setAdaptersError(
        err instanceof Error ? err.message : 'Failed to load available sources.',
      );
    }
  };

  const loadSessions = async () => {
    try {
      const data = await listScrapeSessions();
      setSessions(data.sessions);
    } catch {
      /* list failures are non-fatal */
    }
  };

  useEffect(() => {
    loadAdapters();
    loadSessions();
    return () => {
      clearStream();
    };
  }, [clearStream]);

  // Refresh the recent-session list periodically so statuses stay current.
  useEffect(() => {
    const id = setInterval(loadSessions, 5000);
    return () => clearInterval(id);
  }, []);

  // Persist active session ID when it changes
  useEffect(() => {
    if (typeof localStorage !== 'undefined') {
      if (activeSessionId) {
        localStorage.setItem(activeSessionKey, activeSessionId);
      } else {
        localStorage.removeItem(activeSessionKey);
      }
    }
  }, [activeSessionId]);

  // Restore active session on mount if we have a persisted session ID
  useEffect(() => {
    if (activeSessionId && !activeSession) {
      // Fetch the session to restore UI state
      getScrapeSession(activeSessionId)
        .then((session) => {
          if (session) {
            setActiveSession(session);
            if (session.status === 'running' || session.status === 'queued') openStream(activeSessionId);
          }
        })
        .catch(() => {
          // If session not found or error, clear the persisted ID
          setActiveSessionId(null);
        });
    }
  }, []); // Only run on mount

  const regions: Record<string, string[]> = country ? locationCatalog[country] : {};
  const searchLocation = [city, region, COUNTRIES.find(option => option.code === country)?.label]
    .filter(Boolean).join(', ');

  const startScrape = async () => {
    setStreamError(null);
    setEvents([]);
    setCreating(true);
    try {
      const sources = [...selectedSources];
      if (sources.length === 0) {
        setStreamError('Select at least one source.');
        setCreating(false);
        return;
      }

      if (!query.trim() && !searchLocation) {
        setStreamError('Enter a job title, keyword, or location.');
        return;
      }
      const created = await createScrapeSession({
        filter: {
          q: query.trim() || undefined,
          page: 1,
          limit: 20,
          sort: 'createdAt',
          order: 'desc',
          locations: searchLocation ? [searchLocation] : [],
          workArrangement: remote ? 'remote' : undefined,
          postedWithinHours: postedWithinHours || undefined,
          jobType: jobType || undefined,
          easyApply: easyApply || undefined,
          country: country || undefined,
          provinceState: region || undefined,
          city: city || undefined,
          radiusKm: radiusKm || undefined,
          excludeKeywords: excludeKeywords || undefined,
          excludeCompanies: excludeCompanies || undefined,
          fetchDescription,
        },
        sources,
        locations: searchLocation ? [searchLocation] : [],
      });

      live.setFilter(previous => ({ ...previous, page: 1 }));
      setActiveSessionId(created.id);
      setActiveSession({
        ...created,
        status: 'queued' as ScrapeSessionStatus,
        locations: [],
        counts: [],
        totalFetched: 0,
        totalSaved: 0,
        totalSkipped: 0,
        totalFailed: 0,
        cancelRequested: false,
        startedAt: created.createdAt,
        completedAt: undefined,
        updatedAt: created.createdAt,
      } as unknown as ScrapeSession);

      const started = await runScrapeSession(created.id);
      setActiveSession((session) => session ? { ...session, status: started.status } : session);
      openStream(created.id);
      loadSessions();
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Failed to start scrape session.');
    } finally {
      setCreating(false);
    }
  };

  const openStream = (sessionId: string) => {
    clearStream();
    // Reset progress tracking
    setElapsedMs(0);
    setEta('Calculating…');

    const ctrl = scrapeEventStream(
      sessionId,
      (event) => {
        setEvents((prev) => [...prev.slice(-99), event]);

        // Track progress events for elapsed time and ETA
        if (event.type === 'progress' || event.type === 'source_started' || event.type === 'job_discovered' || event.type === 'job_saved' || event.type === 'job_skipped') {
          if (event.elapsedMs !== undefined) {
            setElapsedMs(event.elapsedMs);
          }
          if (event.eta) {
            setEta(event.eta);
          }
        }

        if (event.type === 'job_saved' && !refreshTimer.current) {
          refreshTimer.current = setTimeout(() => {
            refreshTimer.current = undefined;
            refreshResults();
          }, 400);
        }

        if (event.counts) {
          setActiveSession((s) =>
            s ? { ...s, counts: event.counts as ScrapeSession['counts'] } : s,
          );
        }
      },
      (err) => {
        setStreamError(err instanceof Error ? err.message : 'SSE stream error.');
      },
    );
    streamRef.current = ctrl;

    // Poll session status so we reflect completion even if SSE drops.
    pollRef.current = setInterval(async () => {
      try {
        const s = await getScrapeSession(sessionId);
        setActiveSession(s);
        // Dispatch event when session completes a batch (paused) or finishes (completed/cancelled/failed)
        if (s && (s.status === 'completed' || s.status === 'cancelled' || s.status === 'failed' || s.status === 'paused')) {
          console.log('[Scrape] Dispatching jn:scrape-completed:', { sessionId, totalSaved: s.totalSaved, status: s.status });
          // Trigger a custom event so Jobs page can refetch
          window.dispatchEvent(new CustomEvent('jn:scrape-completed', { detail: { sessionId, totalSaved: s.totalSaved, status: s.status } }));
          clearStream();
          void loadSessions();
        }
      } catch {
        /* ignore poll errors */
      }
    }, POLL_INTERVAL_MS);
  };

  const handleCancel = async () => {
    if (!activeSessionId) return;
    try {
      await cancelScrapeSession(activeSessionId);
      const s = await getScrapeSession(activeSessionId);
      setActiveSession(s);
      setStreamError(null);
      clearStream();
      loadSessions();
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Failed to cancel session.');
    }
  };

  const toggleSource = (sourceId: string) => {
    setSelectedSources((prev) =>
      prev.includes(sourceId) ? prev.filter((s) => s !== sourceId) : [...prev, sourceId],
    );
  };

  const statusColor = (status?: string) => {
    switch (status) {
      case 'running': return 'bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300';
      case 'queued': return 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300';
      case 'paused': return 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300';
      case 'completed': return 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300';
      case 'cancelled': return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300';
      case 'failed': return 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300';
      default: return 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400';
    }
  };

  const terminal = activeSession
    ? activeSession.status === 'completed' ||
      activeSession.status === 'cancelled' ||
      activeSession.status === 'failed'
    : false;

  const paused = activeSession?.status === 'paused';

  const workerMissing = adapters.some((adapter) => !adapter.configured);
  const googleSearch = new URLSearchParams({
    q: [query.trim(), 'jobs', searchLocation]
      .filter(Boolean).join(' '),
  });

  return (
    <div className="space-y-6">
      <section className="layer-panel space-y-5 p-4 sm:p-6">
        <header>
          <h1 className="workspace-heading">Discover jobs</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Search selected sources. Open a saved job to tailor your resume and prepare the application.
          </p>
        </header>

        <RankingControls list={live} />
        <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); void startScrape(); }}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1.4fr_1fr_1fr_1fr]">
            <label className="grid gap-1 text-sm font-medium">
              Job title or keywords
              <input value={query} onChange={(event) => setQuery(event.target.value)} className={fieldClass} placeholder="Software engineer" />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Country
              <select aria-label="Country" value={country} onChange={(event) => {
                setCountry(event.target.value as typeof country);
                setRegion('');
                setCity('');
              }} className={fieldClass}>
                <option value="">Use board default</option>
                {COUNTRIES.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Province or state
              <select aria-label="Province or state" className={fieldClass} value={region} disabled={!country} onChange={(event) => {
                setRegion(event.target.value);
                setCity('');
              }}>
                <option value="">{country ? 'Any province or state' : 'Choose a country first'}</option>
                {Object.keys(regions).map(name => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              City
              <select aria-label="City" className={fieldClass} value={city} disabled={!region} onChange={(event) => setCity(event.target.value)}>
                <option value="">{region ? 'Any city' : 'Choose a province or state first'}</option>
                {(regions[region] ?? []).map(name => <option key={name}>{name}</option>)}
              </select>
            </label>
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Sources</legend>
            {adaptersError && <p className="text-sm text-red-600 dark:text-red-400">{adaptersError}</p>}
            <div className="flex flex-wrap gap-2">
              {adapters.map((adapter) => {
                return (
                  <label key={adapter.sourceId} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm has-[:checked]:border-indigo-500 has-[:disabled]:opacity-50 dark:border-slate-700">
                    <input type="checkbox" checked={selectedSources.includes(adapter.sourceId)}
                      disabled={!adapter.configured}
                      onChange={() => toggleSource(adapter.sourceId)} className="accent-indigo-600" />
                    {SOURCE_LABELS[adapter.sourceId] ?? adapter.sourceId}
                  </label>
                );
              })}
            </div>
            {workerMissing && (
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Set up the local worker with <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">.\workers\jobspy\setup.ps1</code> and reload to enable job board search.
              </p>
            )}
          </fieldset>

          <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <summary className="cursor-pointer text-sm font-semibold">Search filters</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="grid gap-1 text-sm">
                Job type
                <select value={jobType} onChange={(event) => setJobType(event.target.value as typeof jobType)} className={fieldClass}>
                  <option value="">Any</option>
                  <option value="fulltime">Full time</option><option value="parttime">Part time</option>
                  <option value="contract">Contract</option><option value="internship">Internship</option>
                  <option value="temporary">Temporary</option>
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                Posted within
                <select value={postedWithinHours} onChange={(event) => setPostedWithinHours(Number(event.target.value) || '')} className={fieldClass}>
                  <option value="">Any time</option>
                  <option value="24">24 hours</option><option value="72">3 days</option><option value="168">1 week</option>
                  <option value="720">30 days</option>
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                Radius (km)
                <input type="number" min="1" max="500" value={radiusKm}
                  onChange={(event) => setRadiusKm(Number(event.target.value) || '')} className={fieldClass} placeholder="50" />
              </label>
              <label className="grid gap-1 text-sm">
                Exclude keywords
                <input value={excludeKeywords} onChange={(event) => setExcludeKeywords(event.target.value)} className={fieldClass} placeholder="senior, manager" />
              </label>
              <label className="grid gap-1 text-sm">
                Exclude companies
                <input value={excludeCompanies} onChange={(event) => setExcludeCompanies(event.target.value)} className={fieldClass} placeholder="Company names, separated by commas" />
              </label>
            </div>
            <div className="mt-4 flex flex-wrap gap-4 text-sm">
              {[
                { label: 'Remote only', checked: remote, change: setRemote },
                { label: 'Easy Apply only', checked: easyApply, change: setEasyApply },
                { label: 'Fetch full descriptions', checked: fetchDescription, change: setFetchDescription },
              ].map(({ label, checked, change }) => (
                <label key={label} className="flex items-center gap-2">
                  <input type="checkbox" checked={checked} onChange={(event) => change(event.target.checked)} className="accent-indigo-600" />
                  {label}
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
              Available filters vary by job board.
            </p>
          </details>

          <div className="flex flex-wrap items-center gap-2 sm:gap-4">
            <button type="submit" disabled={creating || selectedSources.length === 0 || activeSession?.status === 'running'}
              className="workspace-touch-target rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
              {creating ? 'Starting…' : 'Search and save'}
            </button>
            <a href={`https://www.google.com/search?${googleSearch}`} target="_blank" rel="noopener noreferrer"
              className="workspace-touch-target inline-flex items-center px-2 text-sm font-medium text-indigo-700 underline-offset-4 hover:underline dark:text-indigo-300">
              Open Google Search ↗
            </a>
          </div>
        </form>
      </section>

      {/* Stream error */}
      {streamError && (
        <div className="p-3 rounded text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/30">
          {streamError}
        </div>
      )}

      {/* Active session */}
      {activeSessionId && activeSession && (
        <div className="layer-panel p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-1">Active session</h3>
              <div className="text-sm font-mono text-slate-700 dark:text-slate-200 truncate max-w-[200px]">
                {activeSessionId}
              </div>
            </div>
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold ${statusColor(activeSession.status)}`}>
              {activeSession.status}
            </span>
          </div>

          {/* Progress summary with elapsed time and ETA */}
          <div className="grid gap-2 sm:grid-cols-6 mb-3">
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Fetched</div>
              <div className="text-sm font-mono font-semibold">{activeSession.totalFetched}</div>
            </div>
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Saved</div>
              <div className="text-sm font-mono font-semibold text-green-700 dark:text-green-400">
                {activeSession.totalSaved}
              </div>
            </div>
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Duplicates</div>
              <div className="text-sm font-mono font-semibold">
                {activeSession.counts?.reduce((sum, c) => sum + c.duplicates, 0) ?? 0}
              </div>
            </div>
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Missing JD</div>
              <div className="text-sm font-mono font-semibold text-amber-700 dark:text-amber-400">
                {activeSession.counts?.reduce((sum, c) => sum + c.missingDescriptions, 0) ?? 0}
              </div>
            </div>
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Skipped</div>
              <div className="text-sm font-mono font-semibold">{activeSession.totalSkipped}</div>
            </div>
            <div className="p-2 rounded bg-slate-50 dark:bg-slate-800/50">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Failed</div>
              <div className="text-sm font-mono font-semibold text-red-700 dark:text-red-400">
                {activeSession.totalFailed}
              </div>
            </div>
          </div>

          {/* Elapsed time and ETA */}
          <div className="flex items-center gap-4 mb-3 flex-wrap text-xs">
            <span className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              Elapsed: <span className="font-mono text-slate-700 dark:text-slate-200">{formatElapsed(elapsedMs)}</span>
            </span>
            <span className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              ETA: <span className="font-mono text-slate-700 dark:text-slate-200">{eta}</span>
            </span>
            {activeSession.status === 'running' && (
              <span className="px-2 py-1 rounded bg-indigo-100 dark:bg-indigo-900/30 border border-indigo-200 dark:border-indigo-900/40 text-indigo-700 dark:text-indigo-400 animate-pulse">
                ● Processing…
              </span>
            )}
          </div>

          {/* Per-source breakdown */}
          {activeSession.counts && activeSession.counts.length > 0 && (
            <div className="mb-3">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Per-source breakdown</div>
              <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4 text-[10px]">
                {activeSession.counts.map((c) => (
                  <div key={c.source} className="p-2 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                    <div className="font-medium text-slate-700 dark:text-slate-200 capitalize">{c.source}</div>
                    <div className="grid grid-cols-7 gap-1 text-slate-600 dark:text-slate-400">
                      <span>↓{c.fetched}</span>
                      <span className="text-green-600 dark:text-green-400">✓{c.saved}</span>
                      <span className="text-amber-600 dark:text-amber-400">⟳{c.duplicates}</span>
                      <span className="text-red-600 dark:text-red-400">✗{c.failed}</span>
                      <span className="text-slate-600 dark:text-slate-400">−{c.missingDescriptions}</span>
                      <span className="text-blue-600 dark:text-blue-400">≈{c.matchedFilters}</span>
                      <span className="text-slate-500 dark:text-slate-500">⌭{c.skipped}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {paused && (
            <div className="mb-3 p-2 rounded bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-900/40">
              <div className="text-xs font-medium text-blue-700 dark:text-blue-400 mb-1">Ready for next batch</div>
              <div className="text-xs text-slate-600 dark:text-slate-400">
                Next offset: <span className="font-mono">{(activeSession as any).nextOffset ?? 0}</span>
                &nbsp;|&nbsp; Batch size: <span className="font-mono">{(activeSession as any).batchLimit ?? 10}</span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-3 mb-3 flex-wrap">
            {(!terminal || activeSession.status === 'running') && (
              <button
                onClick={handleCancel}
                disabled={terminal}
                className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                Cancel
              </button>
            )}
            {!terminal && activeSession.status !== 'running' && activeSession.status !== 'queued' && (
              <button
                onClick={() => openStream(activeSessionId)}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition"
              >
                Reconnect stream
              </button>
            )}
            {paused && (
              <button
                onClick={async () => {
                  try {
                    const started = await runScrapeSession(activeSessionId);
                    setActiveSession({ ...activeSession, status: started.status });
                    openStream(activeSessionId);
                  } catch (error) {
                    setStreamError(error instanceof Error ? error.message : 'Could not load the next batch.');
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition"
              >
                Load next batch
              </button>
            )}
          </div>

          {activeSession.errorMessage && (
            <div className="p-2 rounded text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/30 mb-3">
              {activeSession.errorMessage}
            </div>
          )}

          <div className="max-h-64 overflow-y-auto border rounded p-2 text-xs bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700">
            {events.length === 0 ? (
              <div className="text-slate-500 dark:text-slate-500">Waiting for events…</div>
            ) : (
              <div className="space-y-2">
                {events.map((ev, i) => (
                  <div key={i} className="flex gap-2">
                    <span className="shrink-0">{TYPE_ICONS[ev.type] ?? '•'}</span>
                    <div className="flex-1">
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] font-semibold capitalize text-slate-400">{ev.type}</span>
                        {ev.source && (
                          <span className="text-[10px] text-indigo-600 dark:text-indigo-400">[{ev.source}]</span>
                        )}
                        <span className="text-[10px] text-slate-400">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="text-sm text-slate-700 dark:text-slate-200 leading-snug">
                        {ev.message}
                        {ev.jobTitle && <span className="ml-2 font-mono text-slate-500 dark:text-slate-400">— {ev.jobTitle}</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {terminal && (
            <div className="mt-3 p-3 rounded bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-900/40 text-sm">
              Session {activeSession.status}. {activeSession.totalSaved} job(s) saved — open the Jobs page to view them.
            </div>
          )}
        </div>
      )}

      {/* Live Job Postings table */}
      {(liveJobs.length > 0 || (activeSessionId && activeSession)) && (
        <div className="layer-panel p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Live Job Postings</h3>
            {liveJobs.length > 0 && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {live.total} job{live.total !== 1 ? 's' : ''} shown for this session
              </span>
            )}
          </div>
          {live.error && <p role="alert" className="text-sm text-red-700">{live.error}</p>}
          {liveJobs.length === 0 ? (
            <div className="text-sm text-slate-500 dark:text-slate-400 text-center py-4">
              {live.loading ? 'Checking jobs…' : live.onlyMatches ? 'No jobs meet the ATS target yet. Choose Best ATS match first to see all scores.'
                : terminal ? 'No new postings saved in this session.' : 'Waiting for jobs to be discovered…'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table role="table" aria-label="Live job postings" className="workspace-records w-full text-sm border-collapse">
                <thead role="rowgroup">
                  <tr role="row" className="border-b border-slate-200 dark:border-slate-700">
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Title</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Employer</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Location</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Source</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Posted</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Description</th>
                    <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Status</th>
                    <th role="columnheader" className="text-right pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Actions</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {liveJobs.map((job) => (
                    <tr
                      key={job.id}
                      role="row"
                      className="border-b border-slate-100 dark:border-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800/30"
                    >
                      <td role="cell" className="workspace-record-title py-2">
                        <div className="font-medium text-slate-700 dark:text-slate-200">{job.title}</div>
                        <MatchBadge score={job.atsScore} />
                      </td>
                      <td role="cell" data-label="Employer" className="py-2 text-slate-600 dark:text-slate-400">{job.companyName ?? '—'}</td>
                      <td role="cell" data-label="Location" className="py-2 text-slate-600 dark:text-slate-400 text-[11px]">
                        {job.location.city || (job.location.remoteType !== 'unspecified' ? job.location.remoteType : '—')}
                      </td>
                      <td role="cell" data-label="Source" className="py-2 text-slate-600 dark:text-slate-400 text-[11px] font-mono">
                        {job.provenance?.source ?? '—'}
                      </td>
                      <td role="cell" data-label="Posted" className="py-2 text-slate-600 dark:text-slate-400 text-[11px]">
                        {job.createdAt ? new Date(job.createdAt).toLocaleDateString() : '—'}
                      </td>
                      <td role="cell" data-label="Description" className="py-2">
                        <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          job.descriptionStatus === 'complete'
                            ? 'bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400 border border-green-200 dark:border-green-900/40'
                            : job.descriptionStatus === 'partial'
                            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 border border-amber-200 dark:border-amber-900/40'
                            : job.descriptionStatus === 'blocked'
                            ? 'bg-red-100 text-red-700 dark:bg-red-900/20 dark:text-red-400 border border-red-200 dark:border-red-900/40'
                            : 'bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                        }`}>
                          {job.descriptionRetryAt ? 'Rate limited' : job.descriptionStatus}
                        </span>
                      </td>
                      <td role="cell" data-label="Status" className="py-2">
                        <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          job.savedState === 'saved'
                            ? 'bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400 border border-green-200 dark:border-green-900/40'
                            : 'bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                        }`}>
                          {job.savedState}
                        </span>
                      </td>
                      <td role="cell" className="workspace-record-actions py-2 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-2">
                          <button
                            onClick={() => navigate(`/jobs/${job.id}`)}
                            className="px-2.5 py-1 rounded text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition"
                          >
                            View Details
                          </button>
                          {job.sources?.[0]?.url && (
                            <a
                              href={job.sources[0].url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded text-xs font-semibold bg-slate-600 text-white hover:bg-slate-700 transition"
                            >
                              Open Original
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <JobPages list={live} />
        </div>
      )}

      {/* Recent sessions */}
      <div className="layer-panel p-4">
        <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-3">Recent sessions</h3>
        {sessions.length === 0 ? (
          <div className="text-sm text-slate-500">No sessions yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table role="table" aria-label="Recent search sessions" className="workspace-records w-full text-sm border-collapse">
              <thead role="rowgroup">
                <tr role="row" className="border-b border-slate-200 dark:border-slate-700">
                  <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">ID</th>
                  <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Sources</th>
                  <th role="columnheader" className="text-left pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Status</th>
                  <th role="columnheader" className="text-right pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Saved</th>
                  <th role="columnheader" className="text-right pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Fetched</th>
                  <th role="columnheader" className="text-right pb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">Failed</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {sessions.map((s) => (
                  <tr key={s.id} role="row" className="border-b border-slate-100 dark:border-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800/30">
                    <td role="cell" data-label="Session ID" className="workspace-record-title py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      <div className="max-w-[140px] truncate">{s.id}</div>
                    </td>
                    <td role="cell" data-label="Sources" className="py-2 text-[11px] text-slate-600 dark:text-slate-400">{s.sources.join(', ')}</td>
                    <td role="cell" data-label="Status" className="py-2">
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${statusColor(s.status)}`}>
                        {s.status}
                      </span>
                    </td>
                    <td role="cell" data-label="Saved" className="py-2 text-right text-[11px] font-mono text-slate-700 dark:text-slate-200">{s.totalSaved}</td>
                    <td role="cell" data-label="Fetched" className="py-2 text-right text-[11px] font-mono text-slate-700 dark:text-slate-200">{s.totalFetched}</td>
                    <td role="cell" data-label="Failed" className="py-2 text-right text-[11px] font-mono text-slate-700 dark:text-slate-200">{s.totalFailed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
