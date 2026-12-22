import { useEffect, useState } from 'react';
import type { ApplicationAssistView, ApplicationContact } from '@jobnavigator/shared';
import { applicationAssist, getApplicantProfile } from '../lib/api';

const contactLabels = { fullName: 'Full name', email: 'Email', phone: 'Phone' };
const contactFields = Object.keys(contactLabels) as Array<keyof ApplicationContact>;
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-slate-600';

export function ApplicationAssist({ jobId, url, ready, resumeContact }: {
  jobId: string; url: string; ready: boolean; resumeContact?: ApplicationContact;
}) {
  const [session, setSession] = useState<ApplicationAssistView>();
  const [profile, setProfile] = useState<ApplicationContact | undefined>(resumeContact);
  const [selected, setSelected] = useState<ApplicationContact>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (busy) return;
    let active = true;
    const refresh = () => applicationAssist(jobId, 'get').then(result => {
      if (active) setSession(result);
    }).catch(() => undefined);
    void refresh();
    const poll = session?.state && session.state !== 'closed' ? window.setInterval(refresh, 4000) : undefined;
    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [jobId, session?.state, busy]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The assisted browser could not be opened. Use the posting link to continue.');
    } finally {
      setBusy(false);
    }
  };

  const browserAction = (action: 'start' | 'continue' | 'stop') =>
    void run(async () => setSession(await applicationAssist(jobId, action, selected)));
  const fields = contactFields.filter(field => profile?.[field]?.trim());
  const open = session?.state === 'review' || session?.state === 'manual';

  return (
    <div className="mt-5 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
      <h3 className="font-semibold">Assisted autofill</h3>
      <a href={url} target="_blank" rel="noreferrer" className="block break-all text-sm text-indigo-700 underline dark:text-indigo-300">
        {url}
      </a>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {open ? (
        <>
          {session.state === 'review' ? (
            <p className="text-sm" role="status">
              Review the browser window. Filled {session.filled.map(field => contactLabels[field]).join(', ')}.
              {session.skipped.length > 0 && ' Enter ' + session.skipped.map(field => contactLabels[field]).join(', ') + ' manually.'}
              {' Submission is paused. Complete any remaining questions and attach your files yourself.'}
            </p>
          ) : (
            <p className="text-sm" role="status">Continue on the employer form. After you submit and see confirmation, record the outcome here.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {session.state === 'review' && (
              <button type="button" className={button} disabled={busy} onClick={() => browserAction('continue')}>I reviewed the form · Continue in browser</button>
            )}
            <button type="button" className={button} disabled={busy} onClick={() => browserAction('stop')}>Close assisted browser</button>
          </div>
        </>
      ) : ready ? (
        <>
          <p className="text-sm text-slate-600 dark:text-slate-400">Choose contact details {profile && profile === resumeContact ? 'from the approved resume ' : ''}to fill on the employer form. Enter screening answers manually.</p>
          {!profile ? (
            <button type="button" className={button} disabled={busy} onClick={() => void run(async () => {
              const saved = await getApplicantProfile();
              setProfile({ fullName: saved?.fullName, email: saved?.email, phone: saved?.phone });
              setSelected({});
            })}>Choose saved contact details</button>
          ) : (
            <>
              {fields.length ? (
                <fieldset disabled={busy} className="space-y-2">
                  <legend className="sr-only">Contact details to fill</legend>
                  {fields.map(field => (
                    <label key={field} className="flex items-start gap-2 break-all text-sm">
                      <input type="checkbox" checked={Boolean(selected[field])} onChange={event =>
                        setSelected({ ...selected, [field]: event.target.checked ? profile[field]?.trim() : undefined })} />
                      <span><strong>{contactLabels[field]}</strong> {profile[field]}</span>
                    </label>
                  ))}
                </fieldset>
              ) : <p className="text-sm">Save a name, email, or phone number in your application profile first.</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={busy || !Object.values(selected).some(Boolean)}
                  onClick={() => browserAction('start')}>Open and fill selected details</button>
                <button type="button" className={button} disabled={busy} onClick={() => { setProfile(undefined); setSelected({}); }}>
                  {profile === resumeContact ? 'Use saved profile' : 'Reload contact details'}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <p className="text-sm text-slate-600 dark:text-slate-400">Save the draft as Ready for review to choose contact details for autofill.</p>
      )}
      {busy && <p className="text-sm" role="status">Updating assisted browser…</p>}
    </div>
  );
}
