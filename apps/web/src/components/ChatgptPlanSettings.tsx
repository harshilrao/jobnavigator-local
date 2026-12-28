import { useEffect, useRef, useState } from 'react';
import { firstAstraModel, planRoles, usageUrl, type PlanModel, type PlanOptions, type PlanView } from '@jobnavigator/shared';
import { applicationError, changePlan, getPlan, getPlanModels, startPlanSignIn } from '@/lib/api';

const labels = { write: 'Strategy and resume', verify: 'Hiring manager review', letter: 'Cover letter' };
const muted = 'text-sm leading-6 text-slate-600 dark:text-slate-400';
const button = 'workspace-touch-target rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-600';
const select = 'mt-1.5 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const primary = 'workspace-touch-target rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const manage = <a className="text-sm font-semibold text-indigo-700 underline dark:text-indigo-300" href={usageUrl}
  target="_blank" rel="noreferrer">Manage usage ↗</a>;

export function ChatgptPlanSettings() {
  const [view, setView] = useState<PlanView>();
  const [draft, setDraft] = useState<PlanOptions>();
  const [catalog, setCatalog] = useState<PlanModel[]>();
  const models = catalog ?? [];
  const astra = firstAstraModel(models);
  const planFirst = draft?.planFirst != null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [login, setLogin] = useState('');
  const [reload, setReload] = useState(0);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const active = view?.accounts.find(p => p.id === view.active);
  const loading = !view || !!view.pending;
  const apply = (next: PlanView) => {
    setView(next);
    setDraft(next.options);
    if (!next.pending) setLogin('');
  };

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await getPlan();
        if (stopped) return;
        apply(next);
        if (next.pending) timer = setTimeout(poll, 2000);
      } catch (e) { if (!stopped) setError(applicationError(e)); }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [reload]);

  useEffect(() => {
    let stopped = false;
    setCatalog(undefined);
    if (active?.granted && !view?.paused && !view?.pending) {
      void getPlanModels(active.id).then(list => {
        if (!stopped) setCatalog(list);
      }).catch(e => { if (!stopped) setError(applicationError(e)); });
    }
    return () => { stopped = true; };
  }, [active?.id, active?.granted, view?.paused, view?.pending, catalogVersion]);

  useEffect(() => {
    if (view?.welcome && !dialog.current?.open) dialog.current?.showModal();
    if (!view?.welcome) dialog.current?.close();
  }, [view?.welcome]);

  async function change(action: Parameters<typeof changePlan>[0]) {
    setBusy(true);
    setError('');
    try { apply(await changePlan(action)); }
    catch (e) { setError(applicationError(e)); }
    finally { setBusy(false); }
  }

  async function signIn(id?: string) {
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    setBusy(true);
    setError('');
    try {
      const { url } = await startPlanSignIn(id);
      if (new URL(url).origin !== 'https://auth.openai.com') throw new Error('Invalid sign-in address.');
      setLogin(url);
      if (popup) popup.location.replace(url);
      setView(current => current && { ...current, pending: true, message: undefined });
      setReload(n => n + 1);
    } catch (e) { popup?.close(); setError(applicationError(e)); }
    finally { setBusy(false); }
  }

  const using = active?.granted && view?.options?.enabled && !view.paused;
  return <section aria-labelledby="plan-heading" className="layer-panel space-y-4 p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="plan-heading" className="text-base font-semibold">ChatGPT plan</h2>
        <p className={muted}>Choose one ChatGPT model for the whole application or assign models by role.</p>
      </div>
      <span className={'rounded-full px-3 py-1 text-xs font-semibold ' + (using
        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200')}>
        {loading ? view?.pending ? 'Waiting for sign-in' : 'Checking connection' : using ? 'Using ChatGPT plan'
          : view.paused ? 'Paused' : active?.connected ? 'Plan usage off' : 'Disconnected'}
      </span>
    </div>
    <div className="space-y-1 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
      <p className={muted}>Eligible requests use your included allowance. Set app limits and leave extra credits off in ChatGPT to avoid extra spending. {manage}</p>
      <p className={muted}>Autopilot shares the job and resume with the providers it uses. Free FCC agents can use external providers. Local preparation stays in Ollama.</p>
    </div>
    {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700 dark:text-red-300">
      {error}<button className={button} onClick={() => { setError(''); setReload(n => n + 1); setCatalogVersion(n => n + 1); }}>Refresh</button>
    </div>}
    {view?.message && <p className={muted} role="status">{view.message}</p>}
    {view?.pending && <p className={muted}>Complete sign-in on this computer. {login &&
      <a target="_blank" rel="noreferrer" className="underline" href={login}>Open ChatGPT sign-in ↗</a>}</p>}
    {view && <fieldset className="space-y-4" disabled={busy || loading}>
      {view.accounts.map(account => <div key={account.id} className="flex flex-wrap items-center gap-2">
        <span className="mr-auto break-all text-sm font-medium">{account.label} {account.id === active?.id && '· Active'}</span>
        {account.connected && account.id !== active?.id && <button className={button}
          onClick={() => void change({ action: 'select', id: account.id })}>Use account</button>}
        {(!account.granted || (view.paused && account.id === active?.id)) &&
          <button className={button} onClick={() => void signIn(account.id)}>{account.connected ? 'Authorize plan usage' : 'Reconnect'}</button>}
        {account.connected && <button className={button} onClick={() => void change({ action: 'disconnect', id: account.id })}>Disconnect</button>}
      </div>)}
      <button className="rounded-full bg-black px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
        onClick={() => void signIn()}>{view.accounts.length ? 'Add another ChatGPT account' : 'Continue with ChatGPT'}</button>
      {active && view.paused && <div role="status" className="space-y-2 text-sm text-amber-800 dark:text-amber-200">
        <p>{view.paused} {manage}</p>
        {active.granted && <button className={button} onClick={() => void change({ action: 'resume', id: active.id })}>Resume plan requests</button>}
      </div>}
      {active?.granted && draft && <>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" role="switch" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
          Use my ChatGPT plan in Autopilot
        </label>
        <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" role="switch" checked={planFirst} disabled={!draft.enabled}
              onChange={e => setDraft({ ...draft, astraFirst: false, planFirst: e.target.checked ? '' : null })} />
            ChatGPT first
          </label>
          {planFirst && <label className="block text-sm">Model for all agents
            <select className={select} value={draft.planFirst ?? ''} disabled={!draft.enabled}
              onChange={e => setDraft({ ...draft, planFirst: e.target.value })}>
              <option value="">Automatic{models[0] ? ' · ' + models[0].display_name : ''}</option>
              {draft.planFirst && !models.some(m => m.slug === draft.planFirst) &&
                <option value={draft.planFirst}>{draft.planFirst} (unavailable)</option>}
              {models.map(m => <option key={m.slug} value={m.slug}>{m.display_name}</option>)}
            </select>
          </label>}
          <p className={muted}>With Automatic fallback enabled, a confirmed plan limit switches the current step and remaining work to free or local FCC models. Resume plan requests here after your limit resets.</p>
          {(planFirst || draft.astraFirst) && <label className="flex items-start gap-2 text-sm">
            <input className="mt-1" type="checkbox" checked={!!draft.compact} disabled={!draft.enabled}
              onChange={e => setDraft({ ...draft, compact: e.target.checked })} />
            Five-stage workflow for new runs · Analyze requirements and skills together, write, review against the original, draft the letter and check its claims.
          </label>}
        </div>
        {!planFirst && <div className="space-y-1 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" role="switch" checked={!!draft.astraFirst}
              disabled={!draft.enabled || (!astra && !draft.astraFirst)}
              onChange={e => setDraft({ ...draft, astraFirst: e.target.checked })} />
            Use Astra first
          </label>
          <p className={muted}>{astra ? astra.display_name : 'Astra'} handles every AI step, from job analysis through the final letter check.
            With <strong>Automatic fallback</strong> on, free or local FCC agents take over when ChatGPT reports a usage limit.</p>
          {catalog && !astra && <p className="text-sm text-amber-800 dark:text-amber-300" role="status">
            This account doesn’t list an Astra model. Refresh ChatGPT models or choose a different account.
          </p>}
        </div>}
        {!planFirst && !draft.astraFirst && <div className="grid gap-3 md:grid-cols-3">
          {planRoles.map(role => {
            const value = draft.models[role];
            return <label className="min-w-0 text-sm font-medium" key={role}>{labels[role]}
              <select disabled={!draft.enabled} className={select} value={value ?? '#fcc'} onChange={e => setDraft({
                ...draft, models: { ...draft.models, [role]: e.target.value === '#fcc' ? null : e.target.value },
              })}>
                <option value="">Automatic{models[0] ? ' · ' + models[0].display_name : ''}</option>
                <option value="#fcc">Free FCC only</option>
                {value && !models.some(m => m.slug === value) && <option value={value}>{value} (unavailable)</option>}
                {models.map(m => <option key={m.slug} value={m.slug}>{m.display_name}</option>)}
              </select>
            </label>;
          })}
        </div>}
        {!planFirst && <p className={muted}>{draft.astraFirst
          ? 'Your individual model choices stay saved. After the limit resets, select Resume plan requests here to use Astra again.'
          : 'FCC handles analysis, skills, ATS suggestions and letter checks. With plan usage on, FCC uses only free or local models. Automatic fallback also applies to failed ChatGPT requests.'}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={(draft.enabled && !!draft.astraFirst && !astra) || JSON.stringify(draft) === JSON.stringify(view.options)}
            onClick={() => void change({ action: 'save', id: active.id, options: draft })}>Save ChatGPT settings</button>
          <button className={button} onClick={() => { setError(''); setCatalogVersion(n => n + 1); }}>Refresh ChatGPT models</button>
        </div>
      </>}
    </fieldset>}
    <dialog ref={dialog} onCancel={e => { e.preventDefault(); if (active) void change({ action: 'welcome', id: active.id }); }}
      className="m-auto max-w-sm space-y-4 rounded-2xl p-6 shadow-xl backdrop:bg-black/40 dark:bg-slate-900 dark:text-slate-100">
      <h2 className="text-lg font-semibold">ChatGPT connected</h2>
      <p className={muted}>Eligible Autopilot requests can now use your ChatGPT allowance. You can change access, limits and credit permissions in ChatGPT.</p>
      <div className="flex items-center justify-between">{manage}
        {active && <button className={primary} disabled={busy} onClick={() => void change({ action: 'welcome', id: active.id })}>Continue</button>}
      </div>
    </dialog>
  </section>;
}
