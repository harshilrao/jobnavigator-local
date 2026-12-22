import { useKeywordSelection } from './useKeywordSelection';
import { useEffect, useImperativeHandle, type Ref, useMemo, useRef, useState } from 'react';
import { experienceHeading, removeResumeHighlight } from '@jobnavigator/shared';
import { suggestResumeSectionEdit, type CanonicalResume } from '../lib/api';
import { sectionKeywords } from './sectionKeywords';
import { Field } from './ResumeEditor';

type Role = CanonicalResume['experience'][number];
export const blankRole = (): Role => ({
  title: '', company: '', startDate: '', current: false, description: '', technologies: [], highlights: [],
});

type Props = {
  initialField?: string;
  allowRoleChanges?: boolean;
  resume: CanonicalResume;
  keywordAction: Ref<(term: string) => void>;
  documentId: string;
  keywords: string[];
  jdText?: string;
  disabled: boolean;
  onChange: (resume: CanonicalResume) => void;
};

const control = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const button = 'rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50';
const heading = (role: Role) => Object.values(experienceHeading(role.title, role.company)).filter(Boolean).join(', ');

export function ExperienceEditor({ initialField, allowRoleChanges, keywordAction, resume, documentId, keywords, jdText, disabled, onChange }: Props) {
  const target = /^experience(\d+)(?:\.(\d+))?$/.exec(initialField ?? '');
  const [index, setIndex] = useState(target && resume.experience[Number(target[1])] ? Number(target[1])
    : allowRoleChanges ? resume.experience.length - 1 : 0);
  const [position, setPosition] = useState(target?.[2] === undefined ? -1 : Number(target[2]));
  const [text, setText] = useState(resume.experience[index].highlights[position] ?? '');
  const [suggestion, setSuggestion] = useState<{ keyword?: string; notes: string }>();
  const selection = useKeywordSelection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const role = resume.experience[index];
  const [expandNewRole] = useState((!role.company && !role.title) || (!!target && position < 0));
  const original = role.highlights[position] ?? '';
  const { coverage, otherTools } = useMemo(() => sectionKeywords(jdText ?? '', keywords, resume),
    [resume, keywords, jdText]);
  const { missing, covered } = coverage('experience');
  const update = (patch: Partial<Role>) => onChange({
    ...resume, experience: resume.experience.map((item, at) => at === index ? { ...item, ...patch } : item),
  });

  function select(at: number, bullet: number) {
    if (text !== original && !window.confirm('Discard the unapplied bullet?')) return;
    setIndex(at);
    setPosition(bullet);
    setText(resume.experience[at].highlights[bullet] ?? '');
    setSuggestion(undefined);
    selection.clear();
    setError('');
  }

  function choose(term: string) {
    if (!busy && !disabled) selection.choose(term, item => void generate('generate', item));
  }
  useImperativeHandle(keywordAction, () => choose);
  async function generate(action: 'generate' | 'humanize', term?: string) {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    const notes = suggestion?.notes ?? text.trim();
    // A user's own notes take priority. Humanizing never selects a new term.
    const focus = action === 'generate' && (!notes || notes === original.trim()) ? missing[0] : undefined;
    const selectedKeywords = selection.multiple && selection.selected.length ? selection.selected : undefined;
    const keyword = selectedKeywords?.[0] ?? term ?? suggestion?.keyword ?? focus;
    try {
      const result = await suggestResumeSectionEdit(documentId, {
        kind: 'bullet', experienceAction: action, keyword, selectedKeywords,
        original: action === 'humanize' ? text.trim() : notes, facts: '',
        role: [heading(role), role.description, ...role.technologies].filter(Boolean).join(' · ').slice(0, 500),
        existingWording: role.highlights.filter((_, at) => at !== position).join('\n').slice(0, 5000),
        jdText: jdText?.slice(0, 6000), jobTerms: [...missing, ...otherTools].slice(0, 100),
        previousSuggestions: suggestion && action === 'generate' ? [text.trim()] : undefined,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setText(result.text);
      setSuggestion({ keyword, notes });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not generate a bullet. Try again.');
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function apply() {
    const value = text.trim().replace(/\s+/g, ' ');
    if (!value && position >= 0) {
      if (!window.confirm('Remove the selected bullet from this role?')) return;
      update(removeResumeHighlight(role, position));
    } else {
      const highlights = [...role.highlights];
      highlights[position < 0 ? highlights.length : position] = value;
      update({ highlights });
    }
    setPosition(-1);
    setText('');
    setSuggestion(undefined);
    selection.clear();
    setError('');
  }

  return <fieldset disabled={disabled || busy} className="min-w-0 space-y-4">
    <label className="block text-sm font-medium">Role
      <select className={control} value={index} onChange={event => select(Number(event.target.value), -1)}>
        {resume.experience.map((item, at) => <option key={at} value={at}>{heading(item) || 'Role ' + (at + 1)}</option>)}
      </select>
    </label>
    {allowRoleChanges && <div className="flex flex-wrap gap-2">
      <button className={button} type="button" onClick={() => {
        if (text !== original && !window.confirm('Discard the unapplied bullet?')) return;
        onChange({ ...resume, experience: [...resume.experience, blankRole()] });
      }}>Add work experience</button>
      <button className={button} type="button" onClick={() => {
        if (window.confirm('Remove this role and its bullets from the draft?')) {
          onChange({ ...resume, experience: resume.experience.filter((_, at) => at !== index) });
        }
      }}>Remove role</button>
    </div>}
    <details open={expandNewRole || undefined} className="rounded-lg border p-3 dark:border-slate-700">
      <summary className="cursor-pointer text-sm font-medium">Role details</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Job title" value={role.title} onChange={title => update({ title })} />
        <Field label="Employer" value={role.company} onChange={company => update({ company })} />
        <Field label="Location" value={role.location} onChange={location => update({ location })} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={role.current} onChange={event => update({ current: event.target.checked })} /> Current role
        </label>
        <Field label="Start date" value={role.startDate} onChange={startDate => update({ startDate })} />
        <Field label="End date" value={role.endDate} onChange={endDate => update({ endDate })} />
        <Field label="Role context (optional)" value={role.description} rows={2} onChange={description => update({ description })} />
        <Field label="Technologies, one per line" value={role.technologies.join('\n')} rows={2}
          onChange={value => update({ technologies: value.split('\n') })} />
      </div>
    </details>
    <label className="block text-sm font-medium">Bullet to edit
      <select className={control} value={position} onChange={event => select(index, Number(event.target.value))}>
        <option value={-1}>New bullet</option>
        {role.highlights.map((line, at) => line.trim() && <option key={at} value={at}>{line}</option>)}
      </select>
    </label>
    {selection.controls}
    {[missing, selection.multiple ? [...otherTools, ...covered] : otherTools].map((terms, index) => {
      if (!terms.length) return null;
      const buttons = <div className="flex max-h-32 flex-wrap gap-2 overflow-auto">
        {terms.map(term => <button key={term} type="button" aria-pressed={selection.multiple ? selection.selected.includes(term) : term === suggestion?.keyword}
          className="rounded-full border px-3 py-1 text-xs font-medium hover:border-indigo-500 aria-pressed:bg-indigo-700 aria-pressed:text-white"
          onClick={() => choose(term)}>{term}</button>)}
      </div>;
      return index === 0 || selection.multiple ? <div key={index}>
        <p className="mb-2 text-sm font-medium">{index ? 'Other and covered keywords' : 'Missing in experience'}</p>
        {buttons}
      </div> : <details key="other">
        <summary className="mb-2 cursor-pointer text-sm">Other and covered keywords ({terms.length})</summary>
        {buttons}
      </details>;
    })}
    <label className="block text-sm font-medium">Bullet wording
      <textarea className={control} rows={4} maxLength={5000} value={text}
        placeholder="Choose a keyword, generate a bullet or enter rough notes."
        onChange={event => { setText(event.target.value); setSuggestion(undefined); setError(''); }} />
    </label>
    {busy && <p role="status" className="text-sm">Writing one bullet…</p>}
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {suggestion && <p className="text-xs text-slate-600 dark:text-slate-300">Check that this describes your work before applying it.</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={() => void generate('generate')}>{suggestion ? 'Regenerate' : 'Generate'}</button>
      <button type="button" className={button} disabled={!text.trim()} onClick={() => void generate('humanize')}>Humanize</button>
      <button type="button" className={button + ' bg-indigo-700 text-white'} disabled={text.trim() === original.trim()} onClick={apply}>
        {position >= 0 && !text.trim() ? 'Remove bullet' : 'Apply bullet'}
      </button>
    </div>
  </fieldset>;
}
