import { useMemo, useState } from 'react';
import { getApplicantProfile, saveApplicantProfile } from '../lib/api';
import { useAutosave } from '../lib/useAutosave';

type ScreeningAnswer = { id: number; question: string; answer: string };

export function ApplicantProfileForm() {
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [questions, setQuestions] = useState<ScreeningAnswer[]>([]);
  const [loadedQuestions, setLoadedQuestions] = useState<ScreeningAnswer[]>();
  const [nextId, setNextId] = useState(0);

  const load = async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const data = await getApplicantProfile();
      const loaded = (data?.qaBank ?? []).map((answer, id) => ({ id, ...answer }));
      setQuestions(loaded);
      setLoadedQuestions(loaded);
      setNextId(loaded.length);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const draft = useMemo(() => loadedQuestions && questions !== loadedQuestions ? {
    qaBank: questions.map(({ question, answer }) => ({ question: question.trim(), answer: answer.trim() })),
  } : null, [questions, loadedQuestions]);
  const incomplete = draft?.qaBank.some(({ question, answer }) => !question || !answer) ?? false;
  const autosave = useAutosave(incomplete ? null : draft, saveApplicantProfile, { hasUnappliedChanges: incomplete });
  const saveStatus = autosave.saving ? 'Saving answers…'
    : autosave.failed ? 'Could not save your answers. Select Save answers to retry.'
    : incomplete ? 'Complete each question and answer to save.'
    : autosave.pending ? 'Answer changes waiting to save…'
    : autosave.saved ? 'Answers saved.'
    : 'Screening answers save automatically.';

  const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';
  return (
    <details className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800"
      onToggle={event => { if (event.currentTarget.open && !loadedQuestions && !loading) void load(); }}>
      <summary className="workspace-touch-target cursor-pointer py-2 text-sm font-semibold text-indigo-700 dark:text-indigo-300">
        Saved screening answers
      </summary>
      {loadedQuestions && (
        <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); autosave.saveNow(); }}>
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
            <button type="submit" disabled={autosave.saving || !autosave.pending} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
              Save answers
            </button>
          </div>
          <p role={autosave.failed ? 'alert' : 'status'} className="text-sm">{saveStatus}</p>
        </form>
      )}
      {loadFailed && <p role="alert" className="mt-2 text-sm">Could not load your screening answers.</p>}
    </details>
  );
}
