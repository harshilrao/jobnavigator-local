import { useEffect, useState } from 'react';
import { listConnections, issueConnection, revokeConnection, type ConnectionInfo } from '@/lib/api';
import { useTabActive } from '@/layout/WorkspaceTabs';

type Kind = ConnectionInfo['kind'];
const kinds: Kind[] = ['mcp', 'extension'];
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 disabled:opacity-50';
const hint = 'text-sm text-slate-600 dark:text-slate-400';

export function ConnectedTools() {
  const [items, setItems] = useState<ConnectionInfo[]>();
  const [optIn, setOptIn] = useState<Partial<Record<Kind, boolean>>>({});
  const [issued, setIssued] = useState<{ kind: Kind; token: string }>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const active = useTabActive();
  useEffect(() => {
    if (!active) { setIssued(undefined); return; }
    let current = true;
    listConnections().then(result => { if (current) { setItems(result); setMessage(''); } })
      .catch(() => { if (current) setMessage('Could not load connections.'); });
    return () => { current = false; };
  }, [active, reload]);
  async function change(kind: Kind, revoke: boolean) {
    if (items?.some(i => i.kind === kind) && !window.confirm('Disconnect the current token immediately?')) return;
    setIssued(undefined);
    setBusy(true);
    try {
      if (revoke) await revokeConnection(kind);
      else setIssued(await issueConnection(kind, !!optIn[kind]));
      setOptIn({});
      setReload(v => v + 1);
    } catch { setMessage('Connection change failed. Refresh before trying again.'); }
    finally { setBusy(false); }
  }
  return <section className="layer-panel space-y-3 p-5" aria-label="Connected tools">
    <h2 className="text-base font-semibold">Connected tools</h2>
    <p className={hint}>Create separate 30-day tokens. Each token works only for this account. Your ChatGPT login stays in JobNavigator.</p>
    <div className="grid gap-4 lg:grid-cols-2">{kinds.map(kind => {
      const mcp = kind === 'mcp';
      const link = items?.find(i => i.kind === kind);
      return <div key={kind} className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
        <h3 className="font-semibold">{mcp ? 'MCP server' : 'Chrome extension'}</h3>
        <p className={hint}>{mcp ? 'Use a bearer token with Streamable HTTP to read jobs, application status, document lists and usage.'
          : 'Load the extension folder in Chrome, then paste this token in its popup to save jobs and preview profile answers.'}</p>
        {mcp && <code className="block break-all text-xs">http://127.0.0.1:3000/api/mcp</code>}
        {link && <p className={hint}>Expires {new Date(link.expiresAt).toLocaleDateString()} · {link.allowActions ? 'Extra permissions enabled' : 'Standard access'}</p>}
        <label className="flex items-start gap-2 text-sm">
          <input className="mt-1" type="checkbox" checked={!!optIn[kind]} onChange={e => setOptIn({ ...optIn, [kind]: e.target.checked })} />
          {mcp ? 'Allow the new token to save jobs and start AI drafts using your configured providers.'
            : 'Allow AI answer drafts using your question and profile. This may use plan credits.'}
        </label>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy || !items} onClick={() => change(kind, false)}>{link ? 'Replace token' : 'Create token'}</button>
          {link && <button className={button} disabled={busy} onClick={() => change(kind, true)}>Revoke</button>}
        </div>
        {issued?.kind === kind && active && <div className="space-y-2">
          <p className={hint}>Copy this token now. You won’t see it again after leaving this tab.</p>
          <input className="w-full rounded border p-2 font-mono text-xs dark:bg-slate-900" aria-label="New token" readOnly value={issued.token} onFocus={e => e.target.select()} />
          <button className={button} onClick={() => setIssued(undefined)}>Hide token</button>
        </div>}
      </div>;
    })}</div>
    {message && <div role="alert">{message} <button className={button} onClick={() => setReload(v => v + 1)}>Refresh</button></div>}
  </section>;
}
