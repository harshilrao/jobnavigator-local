import { useEffect, useState } from 'react';
import {
  agentModelFor, agentRoute, agentSteps, defaultAiModelSettings, isFreeFccModel, reviewAttemptLimit,
  type AgentModel, type AiModelSettings, type AiModelSettingsView,
} from '@jobnavigator/shared';
import { applicationError, getAiModelSettings, saveAiModelSettings, type AIProviderView } from '@/lib/api';
import { modelLabel, suggestedSettings } from '@/lib/fccModels';

const muted = 'text-xs leading-5 text-slate-600 dark:text-slate-400';
const warning = 'text-xs leading-5 text-amber-800 dark:text-amber-300';
const button = 'workspace-touch-target rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50';
const secondary = button + ' border border-slate-300 hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800';
const select = 'workspace-touch-target w-full min-w-0 truncate rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900';
const columns = 'grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]';

function ModelPicker({ label, agent, value, models, automatic, disabled, onChange }: {
  label: string; agent: string; value: string | null; models: string[]; automatic?: string;
  disabled?: boolean; onChange: (id: string | null) => void;
}) {
  const missing = value && !models.includes(value);
  return <label className="block min-w-0">
    <span className={muted + ' lg:sr-only'}>{label}</span>
    <select className={select} aria-label={agent + ' ' + label.toLowerCase()} title={value ?? automatic}
      disabled={disabled} value={value ?? ''} onChange={e => onChange(e.target.value || null)}>
      <option value="">Automatic{automatic ? ' · ' + modelLabel(automatic) : ''}</option>
      {missing && <option value={value}>{modelLabel(value)} (unavailable)</option>}
      {models.map(id => <option key={id} value={id} title={id}>{modelLabel(id)}</option>)}
    </select>
    {!disabled && missing && <span className={warning + ' block break-all'}>Unavailable · {value}</span>}
  </label>;
}

export function AiModelSettingsPanel({ provider, refreshing, refresh }: {
  provider?: AIProviderView; refreshing: boolean; refresh: () => void;
}) {
  const [view, setView] = useState<AiModelSettingsView>();
  const [draft, setDraft] = useState<AiModelSettings>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    setError('');
    getAiModelSettings().then(result => {
      if (!current) return;
      setView(result);
      setDraft(result.settings);
    }).catch(() => {
      if (current) setError('Could not load your AI settings.');
    });
    return () => { current = false; };
  }, [reload]);

  const catalog = provider?.models ?? [];
  const available = new Set(draft?.freeOnly ? catalog.filter(isFreeFccModel) : catalog);
  const models = [...available].sort((a, b) => a.localeCompare(b));
  const online = provider?.reachable && !!models.length;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(view?.settings);
  const duplicate = draft?.automaticFallback && draft.agents.some(row => row.primary && row.primary === row.fallback);

  function edit(settings: AiModelSettings, notice = '') {
    setDraft(settings);
    setError('');
    setMessage(notice);
  }

  function changeModel(selection: AgentModel) {
    if (!draft) return;
    const agents = agentSteps.map(step => agentModelFor(draft, step)).map(row =>
      row.agent === selection.agent ? selection : row);
    edit({ ...draft, agents });
  }

  function changeFreeOnly(freeOnly: boolean) {
    if (!draft) return;
    const keep = (id: string | null) => id && freeOnly && !isFreeFccModel(id) ? null : id;
    const agents = draft.agents.map(row => ({ ...row, primary: keep(row.primary), fallback: keep(row.fallback) }));
    edit({ ...draft, freeOnly, agents }, freeOnly
      ? 'Selections without a free or local label now use Automatic. Save to apply the filter.'
      : 'All FCC models are available. Automatic routing may use paid models after you save.');
  }

  function applyPreset() {
    if (!draft || !view) return;
    if (draft.freeOnly) {
      const agents = agentSteps.map(step => ({
        agent: agentModelFor(draft, step).agent,
        primary: view.freeDefaults[step].find(id => available.has(id)) ?? null,
        fallback: null,
      }));
      edit({ ...draft, agents }, 'Selected the first available free or local model for each agent. Backups follow the free model order.');
      return;
    }
    const preset = suggestedSettings(draft, models);
    edit(preset.settings, preset.missing.length
      ? 'FCC did not list ' + preset.missing.join(', ') + '. Those selections use Automatic. Check the assignments before saving.'
      : 'Suggested models selected. The Skills Agent keeps its current settings.');
  }

  async function save() {
    if (!draft || !view || saving || duplicate) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const settings = await saveAiModelSettings(draft);
      setView({ ...view, settings });
      edit(settings, 'Saved. Autopilot will use these settings from the next step.');
    } catch (reason) {
      setError(applicationError(reason));
    } finally {
      setSaving(false);
    }
  }

  return <section id="ai-models" aria-labelledby="ai-model-title" className="layer-panel min-w-0 space-y-4 p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="ai-model-title" className="text-base font-semibold">AI models</h2>
        <p className={muted}>Choose FCC agents and backups. With ChatGPT first or Astra first, enable Automatic fallback to switch to free or local FCC models at a confirmed plan limit.</p>
      </div>
      <button type="button" className={secondary} disabled={refreshing || saving} onClick={refresh}>
        {refreshing ? 'Refreshing…' : 'Refresh models'}
      </button>
    </div>
    {!view || !draft ? error ? <div role="alert" className="flex items-center gap-3 text-sm">
      {error} <button type="button" className={secondary} onClick={() => setReload(n => n + 1)}>Retry</button>
    </div> : <p role="status" className={muted}>Loading your settings…</p> :
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <div className="grid gap-4 rounded-xl bg-slate-50 p-3 sm:grid-cols-2 xl:grid-cols-4 dark:bg-slate-800/60">
        <div>
          <p className={muted}>Provider</p>
          <p className="text-sm font-semibold">Free Claude Code (FCC)</p>
          <p className={online ? 'text-xs text-emerald-700 dark:text-emerald-400' : warning}>
            {refreshing ? 'Checking gateway…' : online ? models.length + (draft.freeOnly ? ' free or local models' : ' models available')
              : provider?.enabled === false ? 'Disabled' : 'No models available'}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-2">
          <input type="checkbox" role="switch" className="mt-1 h-4 w-4 shrink-0 accent-indigo-600"
            checked={draft.freeOnly} onChange={e => changeFreeOnly(e.target.checked)} />
          <span><span className="text-sm font-medium">Free models only</span>
            <span className={muted + ' block'}>{draft.freeOnly
              ? 'Use free-labeled models and local Ollama for every agent and backup.'
              : 'Paid models can be used, including as backups.'}</span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2">
          <input type="checkbox" role="switch" className="mt-1 h-4 w-4 shrink-0 accent-indigo-600"
            checked={draft.automaticFallback} onChange={e => edit({ ...draft, automaticFallback: e.target.checked })} />
          <span><span className="text-sm font-medium">Automatic fallback</span>
            <span className={muted + ' block'}>{draft.automaticFallback
              ? 'Try a backup for failed FCC calls. ChatGPT first switches only at a confirmed plan limit.' : 'Use only the primary. Backup choices stay saved.'}</span>
          </span>
        </label>
        <div>
          <label className="flex items-center justify-between gap-2 text-sm font-medium">
            Max review attempts
            <select className={select + ' max-w-16'} value={draft.maxReviewAttempts}
              onChange={e => edit({ ...draft, maxReviewAttempts: Number(e.target.value) })}>
              {Array.from({ length: reviewAttemptLimit }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>
          <p className={muted}>{draft.maxReviewAttempts === 1
            ? 'One request per document. The reviewer cannot retry.'
            : 'Per resume or letter, including fallback requests.'}</p>
        </div>
      </div>

      {!refreshing && !online && <p role="status" className={warning}>
        {provider?.error || (catalog.length && draft.freeOnly
          ? 'FCC lists no eligible models. Add a free model or connect Ollama in FCC Admin.'
          : 'Check that FCC is running and has a provider configured.')} Refresh models to update the list.
      </p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Agent assignments</h3>
          <p className={muted}>Automatic follows the server’s model order. Choose a chat model that can return JSON.</p>
        </div>
        <button type="button" className={secondary} disabled={!online || refreshing} onClick={applyPreset}>
          {draft.freeOnly ? 'Use suggested free models' : 'Use suggested models'}
        </button>
      </div>
      {message && <p role="status" className="text-sm text-indigo-800 dark:text-indigo-200">{message}</p>}
      <div className="divide-y divide-slate-200 dark:divide-slate-700">
        <div aria-hidden="true" className={columns + ' hidden pb-2 text-xs font-medium text-slate-500 lg:grid dark:text-slate-400'}>
          <span>Agent</span><span>Primary model</span><span>Fallback model</span>
        </div>
        {agentSteps.map(step => {
          const row = agentModelFor(draft, step);
          const defaults = (draft.freeOnly ? view.freeDefaults : view.defaults)[step];
          const primary = defaults.find(id => available.has(id));
          const backup = defaults.find(id => available.has(id) && id !== (row.primary ?? primary));
          const conflict = draft.automaticFallback && row.primary && row.primary === row.fallback;
          const noRoute = online && !agentRoute(row, defaults, available, draft.automaticFallback).length;
          return <div key={step} className={columns + ' py-3'}>
            <div className="text-sm font-medium sm:col-span-2 lg:col-span-1 lg:pt-2.5">
              {row.agent}
              {step === 'verify' && <p className={muted}>Resume and letter</p>}
              {noRoute && <p className={warning}>Choose an available model.</p>}
            </div>
            <ModelPicker label="Primary model" agent={row.agent} models={models} value={row.primary}
              automatic={primary} onChange={id => changeModel({ ...row, primary: id })} />
            <div className="min-w-0">
              <ModelPicker label="Fallback model" agent={row.agent} models={models} value={row.fallback}
                automatic={backup} disabled={!draft.automaticFallback} onChange={id => changeModel({ ...row, fallback: id })} />
              {conflict && <p role="alert" className={warning}>Choose a different fallback or primary.</p>}
              {!conflict && draft.automaticFallback && online && (row.fallback ? row.fallback === primary && !row.primary : !backup)
                && <p className={warning}>No distinct backup available.</p>}
            </div>
          </div>;
        })}
      </div>
      <p className={muted}>FCC may send job and resume content to external providers. {draft.freeOnly
        ? 'Free labels come from model IDs. Check provider limits and keep FCC Admin’s separate fallback list empty or free-only.'
        : 'Gateway routing rules still apply. Local preparation through Ollama is separate.'}</p>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <button type="button" className={secondary} onClick={() => edit(defaultAiModelSettings())}>Restore defaults</button>
        <div className="flex flex-wrap items-center gap-3">
          {dirty && <><span className={muted}>Unsaved changes</span>
            <button type="button" className={button} onClick={() => edit(view.settings)}>Discard</button></>}
          <button type="button" className={button + ' bg-indigo-600 text-white hover:bg-indigo-700'}
            disabled={!dirty || !!duplicate || saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </fieldset>}
  </section>;
}
