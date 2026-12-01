import { useState } from 'react';
import { getApplicantProfile, saveApplicantProfile, type ApplicantProfile } from '../lib/api';

export function ApplicantProfileForm() {
  const [profile, setProfile] = useState<ApplicantProfile>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [questions, setQuestions] = useState<Array<{ id: number; question: string; answer: string }>>([]);
  const [nextId, setNextId] = useState(0);

  const load = async () => {
    setLoading(true);
    try {
      const data = await getApplicantProfile();
      setProfile(data ?? {});
      setQuestions((data?.qaBank ?? []).map((answer, id) => ({ id, ...answer })));
      setNextId(data?.qaBank?.length ?? 0);
      setMessage('');
      setFailed(false);
    } catch {
      setMessage('Could not load your profile.');
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const save = async () => {
    if (!profile) return;
    setLoading(true);
    try {
      await saveApplicantProfile({ fullName: profile.fullName, email: profile.email, phone: profile.phone, qaBank: questions.map(({ question, answer }) => ({ question: question.trim(), answer: answer.trim() })) });
      setMessage('Profile saved.');
      setFailed(false);
    } catch {
      setMessage('Could not save your profile.');
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';
  const contacts = [['fullName', 'Full name', 'text'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel']] as const;
  return (
    <details className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800"
      onToggle={event => { if (event.currentTarget.open && !profile && !loading) void load(); }}>
      <summary className="cursor-pointer text-sm font-semibold text-indigo-700 dark:text-indigo-300">Application profile and screening answers</summary>
      {profile && (
        <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
          <p className="text-sm text-slate-600 dark:text-slate-400">Use the question label or field name exactly as it appears in the employer form. Leave contact fields empty to use the approved resume.</p>
          {contacts.map(([key, label, type]) => (
            <label key={key} className="block text-sm">{label}
              <input className={field} type={type} maxLength={160} value={profile[key] ?? ''} onChange={event => setProfile({ ...profile, [key]: event.target.value })} />
            </label>
          ))}
          {questions.map((entry, index) => (
            <fieldset key={entry.id} className="grid gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <legend className="px-1 text-xs font-medium">Saved answer {index + 1}</legend>
              <label className="text-sm">Question<input className={field} required maxLength={300} value={entry.question}
                onChange={event => setQuestions(all => all.map(item => item.id === entry.id ? { ...item, question: event.target.value } : item))} /></label>
              <label className="text-sm">Answer<input className={field} required maxLength={2000} value={entry.answer}
                onChange={event => setQuestions(all => all.map(item => item.id === entry.id ? { ...item, answer: event.target.value } : item))} /></label>
              <button type="button" className="justify-self-start text-sm text-red-700 dark:text-red-300" onClick={() => setQuestions(all => all.filter(item => item.id !== entry.id))}>Remove answer</button>
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-3">
            <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700" onClick={() => {
              setQuestions(all => [...all, { id: nextId, question: '', answer: '' }]);
              setNextId(nextId + 1);
            }}>Add screening answer</button>
            <button type="submit" disabled={loading} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Save profile</button>
          </div>
        </form>
      )}
      {message && <p role={failed ? 'alert' : 'status'} className="mt-2 text-sm">{message}</p>}
    </details>
  );
}
