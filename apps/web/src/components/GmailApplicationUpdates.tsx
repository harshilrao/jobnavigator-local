import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  checkApplicationGmail, confirmApplicationGmailReply, connectApplicationGmail, disconnectApplicationGmail, getGmailApplicationStatus,
  setApplicationGmailSchedule,
  dismissApplicationGmailReply,
  type ApplicationView, type GmailApplicationReply, type GmailApplicationStatus,
} from '../lib/api';

const labels: Record<GmailApplicationReply['outcome'], string> = {
  receipt: 'Application receipt', assessment: 'Assessment', interview: 'Interview', offer: 'Offer',
  rejected: 'Rejection', unclear: 'Needs review',
};
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-slate-600';

function ReplyReview({ reply, applications, busy, confirm, dismiss }: {
  reply: GmailApplicationReply;
  applications: ApplicationView[];
  busy: boolean;
  confirm: (jobId: string) => void;
  dismiss: () => void;
}) {
  const [jobId, setJobId] = useState(reply.jobId ?? '');
  const application = applications.find(item => item.jobId === jobId);
  const status = reply.outcome === 'receipt' ? 'applied' : reply.outcome;
  const laterStage = status === 'applied' && application
    && ['assessment', 'interview', 'offer', 'accepted', 'rejected', 'withdrawn'].includes(application.status);
  const alreadyRecorded = application?.status === status;

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap justify-between gap-1">
        <a href={reply.url} target="_blank" rel="noreferrer" className="min-w-0 break-words font-medium text-indigo-700 underline dark:text-indigo-300">
          {reply.subject || 'Open source email'}
        </a>
        <span className="text-sm">{labels[reply.outcome]} · {new Date(reply.receivedAt).toLocaleDateString()}</span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 gap-1 text-sm">
          Application
          <select className="max-w-full rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-600 dark:bg-slate-900"
            value={jobId} onChange={event => setJobId(event.target.value)} disabled={busy}>
            <option value="">Choose an application</option>
            {applications.map(item => <option value={item.jobId} key={item.jobId}>
              {[item.title, item.company].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </label>
        {status !== 'unclear' && (
          <button type="button" className={button} disabled={busy || !application || laterStage || alreadyRecorded}
            onClick={() => confirm(jobId)}>
            {alreadyRecorded ? 'Already recorded' : laterStage ? 'Later status recorded' : 'Confirm status update'}
          </button>
        )}
        {status === 'unclear' && <p className="text-sm">Open the email to review it and record an outcome in Applications.</p>}
        <button type="button" className={button} disabled={busy} onClick={dismiss}>Dismiss suggestion</button>
      </div>
    </li>
  );
}

export function GmailApplicationUpdates({ applications, onUpdate }: {
  applications: ApplicationView[];
  onUpdate: (application: ApplicationView) => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [open, setOpen] = useState(Boolean(searchParams.get('gmail')));
  const [config, setConfig] = useState<GmailApplicationStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const oauth = searchParams.get('gmail');

  useEffect(() => {
    if (busy) return;
    let active = true;
    const refresh = () => void getGmailApplicationStatus().then(value => {
      if (active) setConfig(previous => ({
        ...value,
        replies: value.replies.map(reply => ({
          ...reply, subject: previous?.replies.find(item => item.id === reply.id)?.subject,
        })),
      }));
    }).catch(() => {
      if (active) setError('Could not read the Gmail connection status.');
    });
    refresh();
    const timer = config?.connected ? window.setInterval(refresh, 30_000) : undefined;
    return () => { active = false; window.clearInterval(timer); };
  }, [busy, config?.connected]);

  useEffect(() => {
    if (!oauth) return;
    if (oauth === 'connected') setMessage('Gmail connected.');
    else setError('Gmail could not be connected. Check the OAuth setup and try again.');
    setSearchParams(params => {
      const next = new URLSearchParams(params);
      next.delete('gmail');
      return next;
    }, { replace: true });
  }, [oauth, setSearchParams]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setError('');
    setMessage('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gmail update failed.');
    } finally {
      setBusy(false);
    }
  };

  const connect = () => void run(async () => window.location.assign((await connectApplicationGmail()).url));

  return (
    <details className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">
        Gmail application updates{config?.replies.length ? ` · ${config.replies.length} to review` : ''}
      </summary>
      <div className="mt-4 space-y-3">
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {message && <p role="status" className="text-sm">{message}</p>}
        {config?.checkError && config.checkError !== error && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">{config.checkError}</p>}
        {config && (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Check messages from the <strong>{config.label}</strong> label. Review the suggested matches before updating your application statuses.
            </p>
            {!config.connected && <p className="text-sm text-slate-600 dark:text-slate-400">Google grants read-only mailbox access. JobNavigator checks only the selected label.</p>}
            {!config.configured && <p className="text-sm">Gmail OAuth needs to be configured in the local API.</p>}
            <div className="flex flex-wrap gap-2">
              {(!config.connected || error || config.checkError) && config.configured && (
                <button type="button" className={button} disabled={busy} onClick={connect}>{config.connected ? 'Reconnect Gmail' : 'Connect Gmail'}</button>
              )}
              {config.connected && (
                <>
                  <button type="button" className={button} disabled={busy || !config.configured} onClick={() => void run(async () => {
                    setConfig(await checkApplicationGmail());
                  })}>Check now</button>
                  <button type="button" className={button} disabled={busy} onClick={() => void run(async () => {
                    const connection = await disconnectApplicationGmail();
                    setConfig(connection);
                    setMessage(connection.revoked ? 'Gmail disconnected from JobNavigator.'
                      : 'Local access was removed. You can revoke the remaining permission in your Google Account.');
                  })}>Disconnect Gmail</button>
                </>
              )}
            </div>
            {config.connected && (
              <div className="space-y-1 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={config.autoCheck} disabled={busy || (!config.configured && !config.autoCheck)}
                    onChange={event => {
                      const enabled = event.target.checked;
                      void run(async () => setConfig(await setApplicationGmailSchedule(enabled)));
                    }} />
                  Check every 15 minutes while the local API is running
                </label>
                {config.lastCheckedAt && <p>Last checked {new Date(config.lastCheckedAt).toLocaleString()}</p>}
                {config.nextCheckAt && <p>Next check {new Date(config.nextCheckAt).toLocaleString()}</p>}
              </div>
            )}
          </>
        )}
        {busy && <p role="status" className="text-sm">Working…</p>}
        {config?.limited && <p className="text-sm">Each check looks at the latest 25 labeled messages from the past 30 days.</p>}
        {config?.lastCheckedAt && !config.replies.length && <p className="text-sm">No replies to review.</p>}
        {config && (
          <ul className="divide-y divide-slate-200 dark:divide-slate-700">
            {config.replies.map(reply => <ReplyReview key={reply.id} reply={reply} applications={applications} busy={busy}
              dismiss={() => void run(async () => setConfig(await dismissApplicationGmailReply(reply.id)))}
              confirm={jobId => void run(async () => {
                onUpdate(await confirmApplicationGmailReply(reply.id, jobId));
                setConfig(current => current && { ...current, replies: current.replies.filter(item => item.id !== reply.id) });
                setMessage('Application status updated.');
              })} />)}
          </ul>
        )}
      </div>
    </details>
  );
}
