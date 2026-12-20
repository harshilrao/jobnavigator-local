import { useState } from 'react';
import { matchTarget, type ApplicationRunView, type KeywordAddition, type KeywordPreview } from '@jobnavigator/shared';
import { applicationError, previewApplicationKeywords } from '@/lib/api';

const muted = 'text-sm leading-6 text-slate-600 dark:text-slate-300';
const field = 'mt-1.5 w-full rounded-lg border border-slate-300 bg-white p-2.5 font-normal dark:border-slate-600 dark:bg-slate-950';
const button = 'rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const link = 'text-sm font-semibold text-indigo-700 hover:underline disabled:opacity-50 dark:text-indigo-300';

export function ApplicationKeywords({ run, disabled, onPending, onApply, onUndo }: {
  run: ApplicationRunView;
  disabled: boolean;
  onPending: (pending: boolean) => void;
  onApply: (addition: KeywordAddition) => void;
  onUndo: () => void;
}) {
  const [terms, setTerms] = useState<string[]>([]);
  const [target, setTarget] = useState('summary');
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<KeywordPreview>();
  const [sentence, setSentence] = useState('');
  const [writing, setWriting] = useState(false);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState('');
  const targets = run.review?.keywordTargets;
  const additions = run.review?.additions ?? [];
  const keywords = run.tailored?.keywords ?? [];
  if (!targets?.length || !keywords.length) return null;
  const invalidate = () => {
    setError('');
    setPreview(undefined);
    setSentence('');
  };
  const select = (selected: string[]) => {
    invalidate();
    setTerms(selected);
    onPending(selected.length > 0);
  };
  const group = (label: string, items: typeof keywords) => {
    const options = [...new Set(items.flatMap(item => item.terms))];
    if (!options.length) return null;
    return <fieldset className="space-y-1.5">
      <legend className="text-xs font-semibold text-slate-600 dark:text-slate-400">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(term => {
          const selected = terms.includes(term);
          return <label key={term} className={'inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm '
            + (selected ? 'border-indigo-500 bg-indigo-50 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200'
              : 'border-slate-300 dark:border-slate-600')}>
            <input type="checkbox" checked={selected} disabled={disabled || writing || (!selected && terms.length >= 8)}
              className="accent-indigo-600" onChange={() => select(selected ? terms.filter(t => t !== term) : [...terms, term])} />
            {term}
          </label>;
        })}
      </div>
    </fieldset>;
  };
  const generate = async () => {
    invalidate();
    setWriting(true);
    try {
      const result = await previewApplicationKeywords(run.id, { revision: run.revision, terms, target, notes: notes.trim() });
      setPreview(result);
      setSentence(result.sentence);
    } catch (err) {
      setError(applicationError(err));
    } finally {
      setWriting(false);
    }
  };
  const confirming = run.step === 'confirm';
  const suggestions = run.review?.suggestedTerms ?? [];
  const visible = confirming ? keywords.map(k => ({ ...k, terms: k.terms.filter(term => suggestions.includes(term)) })) : keywords;
  const covered = visible.filter(item => item.applied);
  const showOptions = confirming || manual || !run.review?.comparison?.skipped?.length;
  return <section className="layer-panel space-y-4 p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{confirming ? 'Which of these skills have you used?' : 'Add experience missing from your resume'}</h2>
      <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Coverage target {matchTarget}%</span>
    </div>
    {additions.length > 0 && <div className="space-y-2 rounded-lg bg-emerald-50 p-3 text-sm dark:bg-emerald-950/40">
      {additions.map((item, i) => <div key={i}>
        <strong>{targets.find(t => t.id === item.target)?.label}</strong>
        <p className="mt-0.5">{item.sentence}</p>
      </div>)}
      {!confirming && <button className={link} disabled={disabled || writing || !!terms.length} onClick={onUndo}>Undo last addition</button>}
    </div>}
    {!showOptions && <button className={link} disabled={disabled} onClick={() => setManual(true)}>Choose other skills manually</button>}
    {showOptions && <>
      <p className={muted}>Select up to eight skills you’ve used. Your confirmation is enough, even if the upload doesn’t mention them.
        Choose individual tools from any listed alternatives.</p>
      {confirming && <p className={muted}>Choose skills for one role or your summary. We’ll leave out any you skip.</p>}
      {group('Required', visible.filter(k => k.category === 'required' && (confirming || !k.applied)))}
      {group('Core', visible.filter(k => k.category === 'core' && (confirming || !k.applied)))}
      {group('Preferred', visible.filter(k => k.category === 'preferred' && !k.applied))}
      {!confirming && !!covered.length && <details>
        <summary className={'cursor-pointer ' + link}>Also use keywords already in work or projects</summary>
        <div className="mt-2">{group('Already covered', covered)}</div>
      </details>}
    </>}
    {!!terms.length && <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <strong>{terms.length} of 8 selected</strong>
        <button disabled={writing} className={link} onClick={() => { select([]); setNotes(''); }}>Clear selection</button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="text-sm font-semibold">Where did you use these skills?
          <select className={field} disabled={writing} value={target} onChange={event => { setTarget(event.target.value); invalidate(); }}>
            {targets.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          <span className={'mt-1 block font-normal ' + muted}>{target === 'summary'
            ? 'Adds a sentence to your summary and lists the skills without assigning them to an employer.'
            : 'Adds one bullet to this entry and lists the skills under Technical Skills.'}</span>
        </label>
        <label className="text-sm font-semibold">What you did (optional)
          <textarea className={field} rows={2} maxLength={600} disabled={writing} value={notes}
            placeholder="Add a task or result in your own words" onChange={event => { setNotes(event.target.value); invalidate(); }} />
        </label>
      </div>
      <button className={preview ? link : button} disabled={disabled || writing} onClick={() => void generate()}>
        {writing ? 'Writing sentence…' : preview ? 'Generate again' : 'Generate sentence'}
      </button>
      {preview && <div className="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60">
        <label className="block text-sm font-semibold">Review and edit the sentence
          <textarea className={field} rows={2} maxLength={700} value={sentence} onChange={e => setSentence(e.target.value)} />
        </label>
        {preview.source === 'reference' && <p className={muted}>This wording comes from the illustrative resume. Check each detail before confirming.</p>}
        {preview.source === 'template' && <p className={muted}>A template was used because the model did not return usable wording. You can edit it here.</p>}
        {sentence === preview.sentence && preview.coverage?.percent != null && <p className="text-sm font-semibold">
          Projected coverage · {preview.coverage.covered} of {preview.coverage.total} groups ({preview.coverage.percent}%)
        </p>}
        {sentence === preview.sentence && preview.score != null && run.tailored?.score != null ?
          <p role="status" className="text-sm font-semibold">Projected draft match · {run.tailored.score}% → {preview.score}%</p>
          : <p className={muted}>The match will be recalculated when you apply this wording.</p>}
        <p className={muted}>Confirm this describes your experience. Your cover letter will be refreshed for review.</p>
        <button className={button} disabled={disabled || !sentence.trim()} onClick={() => onApply({ terms, target, sentence: sentence.trim() })}>
          Confirm and add to draft
        </button>
      </div>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </>}
  </section>;
}
