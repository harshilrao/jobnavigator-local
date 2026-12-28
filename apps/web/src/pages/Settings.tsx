import { useState, useEffect } from 'react';
import { deleteAllJobs, getJobs, getProviders, type AIProviderView, getProviderHealth } from '@/lib/api';
import { DatabaseMaintenance } from '@/components/DatabaseMaintenance';
import { ConnectedTools } from '@/components/ConnectedTools';
import { ChatgptPlanSettings } from '@/components/ChatgptPlanSettings';
import { AiModelSettingsPanel } from '@/components/AiModelSettings';
import { useTabReturn } from '@/layout/WorkspaceTabs';

export interface User {
  id: string;
  email: string;
}

function JobDataSettings() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function clearJobs() {
    setBusy(true);
    setMessage('');
    try {
      const { total } = await getJobs({ page: 1, limit: 1, sort: 'createdAt', order: 'desc' });
      if (!total) {
        setMessage('There are no job postings to delete.');
        return;
      }
      if (!window.confirm(`Delete all job postings in your account (currently ${total})? This permanently deletes their notes, saved states, match reports and generated documents. This cannot be undone.`)) return;
      const { deleted } = await deleteAllJobs();
      setMessage(`Deleted ${deleted} job posting${deleted === 1 ? '' : 's'}.`);
    } catch {
      setMessage('Could not clear job postings. Check your Jobs page before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return <section className="layer-panel space-y-3 p-4">
    <h3 className="text-sm font-semibold">Job data</h3>
    <p className="text-sm text-slate-600 dark:text-slate-300">
      Permanently remove all job postings, including saved jobs, their notes, match reports and generated documents.
    </p>
    <button type="button" disabled={busy} onClick={clearJobs}
      className="workspace-touch-target rounded-lg border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-700 disabled:opacity-60 dark:text-red-300">
      {busy ? 'Working…' : 'Delete all jobs'}
    </button>
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}

export function Settings({
  theme,
  setTheme,
  user,
}: {
  theme: 'light' | 'dark' | 'system';
  setTheme: (t: 'light' | 'dark' | 'system') => void;
  user: User | null;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [providers, setProviders] = useState<AIProviderView[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [testing, setTesting] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (user) void loadProviders();
  }, [user?.id]);
  useTabReturn(() => {
    if (user && !providersLoading) void loadProviders();
  });

  async function loadProviders() {
    setProvidersLoading(true);
    setMessage(null);
    try {
      const data = await getProviders();
      setProviders(data.providers);
    } catch {
      setProviders([]);
    } finally {
      setProvidersLoading(false);
    }
  }

  async function testProvider(provider: AIProviderView) {
    const providerId = provider.id;
    setTesting((prev) => ({ ...prev, [providerId]: true }));
    setMessage(null);
    try {
      const health = await getProviderHealth(providerId);
      setProviders((prev) =>
        prev.map((p) => (p.id === providerId ? { ...p, error: undefined, ...health } : p)),
      );
      setMessage(
        health.reachable
          ? `${provider.name} reachable (${health.latencyMs ?? 0}ms)`
          : `${provider.name} unreachable: ${health.error ?? 'unknown error'}`,
      );
    } catch (err) {
      setMessage(
        `Health check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setTesting((prev) => {
        const next = { ...prev };
        delete next[providerId];
        return next;
      });
    }
  }

  if (!user) {
    return (
      <div className="layer-panel p-6 max-w-md mx-auto">
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-4">Settings</h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">Sign in to manage settings.</p>
        <button
          onClick={() => {
            // App handles navigation via TopBar login button; keep this as a hint.
          }}
          className="py-2 px-4 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
        >
          Sign in from the top bar
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="workspace-heading">Settings</h1>
        <p className="workspace-subtitle">
          Signed in as <span className="font-mono">{user.email}</span>.
        </p>
      </div>

      <ConnectedTools key={user.id} />
      <ChatgptPlanSettings key={'plan-' + user.id} />
      <AiModelSettingsPanel key={'models-' + user.id} provider={providers.find(p => p.id === 'fcc-proxy')}
        refreshing={providersLoading || !!testing['fcc-proxy']} refresh={loadProviders} />

      {/* Appearance */}
      <div className="layer-panel p-4">
        <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-3">Appearance</h3>
        <div>
          <label htmlFor="workspace-theme" className="block text-sm font-medium text-slate-600 dark:text-slate-400 mb-1">Theme</label>
          <select
            id="workspace-theme"
            value={theme}
            onChange={(e) => setTheme(e.target.value as 'light' | 'dark' | 'system')}
            className="workspace-touch-target w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
      </div>

      {/* AI provider (Phase 5) */}
      <div className="layer-panel p-4">
        <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase mb-3">
          AI provider
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
          Autopilot can use ChatGPT and free FCC backups. Local preparation uses Ollama.
        </p>
        {providersLoading ? (
          <div className="text-sm text-slate-500">Loading providers…</div>
        ) : (
          <div className="space-y-3">
            {providers.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800"
              >
                <div>
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      {p.name}
                    </span>
                    {p.enabled ? (
                      <span className="text-[10px] rounded px-1.5 py-0.5 bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400 border border-green-200 dark:border-green-900/40">
                        enabled
                      </span>
                    ) : (
                      <span className="text-[10px] rounded px-1.5 py-0.5 bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 border border-amber-200 dark:border-amber-900/40">
                        disabled
                      </span>
                    )}
                  </div>
                  <div className="break-all text-xs text-slate-500 dark:text-slate-400">
                    {p.models.length > 0 && <details>
                      <summary className="cursor-pointer">{p.models.length} available models</summary>
                      <ul className="mt-2 font-mono">{p.models.map(model => <li key={model}>{model}</li>)}</ul>
                    </details>}
                    {p.error}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="text-xs">
                    <span className={`font-medium ${p.reachable ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
                      {p.reachable ? 'reachable' : 'unreachable'}
                    </span>
                    {p.latencyMs !== undefined ? (
                      <span className="text-slate-500 dark:text-slate-400 ml-1">({p.latencyMs}ms)</span>
                    ) : null}
                  </div>
                  <button
                    onClick={() => testProvider(p)}
                    disabled={testing[p.id]}
                    className="workspace-touch-target rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800"
                  >
                    {testing[p.id] ? 'Testing…' : 'Test'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {message && (
          <div className="p-2 rounded text-sm text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-900/30">
            {message}
          </div>
        )}
      </div>

      <DatabaseMaintenance key={user.id} />
      <JobDataSettings />
    </div>
  );
}
