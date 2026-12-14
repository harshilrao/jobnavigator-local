import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { containsJobKeyword } from '@jobnavigator/shared';
import { suggestResumeSectionEdit, type CanonicalResume } from '../lib/api';
import { draftSummaryContext, experienceMonths } from './draftSummary';
import { editTargets, type EditTarget, type WordingUpdate } from './editTargets';
import { sectionKeywords } from './sectionKeywords';
import { Field } from './ResumeEditor';

type Section = 'summary' | 'projects' | 'education' | 'skills';
type Suggestion = { target: EditTarget; text: string; keyword?: string; notice?: string };

function targetsFor(draft: CanonicalResume, section: Section): EditTarget[] {
  if (section === 'skills') return [{
    id: 'skills', label: 'Technical skills', kind: 'bullet', original: '', evidence: draft.skills.map(item => item.name),
    replaces: 'skills', apply: (current, name) => ({ ...current, skills: [...current.skills, { name }] }),
  }];
  const targets = editTargets(draft);
  if (section === 'summary') return targets.filter(target => target.kind === 'summary');
  return targets.filter(target => {
    if (!target.id.startsWith(section + ':')) return false;
    const entry = draft[section][Number(target.id.split(':')[1])];
    return 'name' in entry ? entry.name.trim() : entry.degree.trim() || entry.institution.trim();
  }).sort((a, b) => Number(b.id.endsWith(':append')) - Number(a.id.endsWith(':append')));
}

const unchanged = (a: EditTarget | undefined, b: EditTarget) => a?.id === b.id && a.label === b.label
  && a.original === b.original && a.existingWording === b.existingWording && a.evidence.join('\n') === b.evidence.join('\n');
const button = 'rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50';

export function ResumeAutoSuggestions({ keywordAction, education, draft, section, documentId, jdText, jobTerms, targetTitle, disabled, onApply }: {
  education?: string;
  draft: CanonicalResume;
  section: Section;
  keywordAction: Ref<(term: string) => void>;
  documentId: string;
  jdText?: string | null;
  jobTerms: string[];
  targetTitle?: string;
  disabled: boolean;
  onApply: (update: (draft: CanonicalResume) => WordingUpdate) => void;
}) {
  const [targetId, setTargetId] = useState('');
  const [result, setResult] = useState<Suggestion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const targets = targetsFor(draft, section);
  const target = targets.find(item => item.id === targetId) ?? targets[0];
  const summary = section === 'summary';
  const skill = section === 'skills';
  const { missing, covered } = sectionKeywords(jdText ?? '', jobTerms, draft, education).coverage(section);
  const stale = result && !unchanged(target, result.target);
  const current = stale ? undefined : result;
  const wording = current?.text ?? target?.original ?? '';

  useImperativeHandle(keywordAction, () => term => { void generate('generate', term); });
  async function generate(action: 'generate' | 'humanize', term?: string) {
    if (!target || request.current || disabled) return;
    const humanize = action === 'humanize';
    const keyword = term ?? current?.keyword ?? (!humanize && !summary ? missing[0] : undefined);
    const context = summary && jdText ? draftSummaryContext(draft.basics, jdText, target.evidence, jobTerms, keyword) : undefined;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await suggestResumeSectionEdit(documentId, {
        kind: summary ? 'summary' : 'bullet', experienceAction: action, keyword,
        original: (humanize ? wording : target.original).slice(0, 5000), facts: '',
        role: summary ? undefined : [target.label, ...target.evidence].join(' · ').slice(0, 500),
        writingSection: section,
        existingWording: target.existingWording?.slice(0, 5000),
        previousSuggestions: !humanize && current?.text.trim() ? [current.text.trim()] : undefined,
        evidence: context?.evidence ?? '', jdText: context?.jdText ?? jdText?.slice(0, 6000),
        jobTerms: context?.jobTerms ?? missing.filter(item => item.length <= 80).slice(0, 100),
        targetTitle: summary ? targetTitle?.trim().slice(0, 200) : undefined,
        experienceMonths: summary ? experienceMonths(draft.experience) : undefined,
      }, controller.signal);
      if (!controller.signal.aborted) setResult({ ...response, target, keyword });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not generate a suggestion.');
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function apply() {
    if (!current) return;
    const value = skill ? current.keyword : current.text.trim();
    if (!value) return;
    onApply(latest => {
      const point = targetsFor(latest, section).find(item => item.id === current.target.id);
      if (!point || !unchanged(point, current.target)) return { draft: latest };
      if (skill && latest.skills.some(item => containsJobKeyword(item.name, value))) return { draft: latest };
      return { draft: point.apply(latest, value), replaces: point.replaces ? [point.replaces] : undefined };
    });
    setResult(undefined);
    setError('');
  }

  return <fieldset disabled={disabled || busy} className="min-w-0 space-y-3" aria-label="AI suggestions">
    {!summary && !skill && targets.length > 0 && <label className="grid gap-1 text-sm font-medium">Apply to
      <select className="rounded-lg border bg-transparent p-2" value={target.id}
        onChange={event => { setTargetId(event.target.value); setResult(undefined); setError(''); }}>
        {targets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>}
    {!target && <p className="text-sm">Add a {section === 'projects' ? 'project name' : 'school or degree'} to start.</p>}
    {target && [missing, covered].map((terms, index) => terms.length > 0 && <div key={index}>
      <p className="mb-1 text-sm font-medium">{index ? 'Covered' : 'Missing'} · Select a keyword to generate</p>
      <div className="flex max-h-32 flex-wrap gap-2 overflow-auto">
        {terms.map(term => <button key={term} type="button" aria-pressed={term === current?.keyword}
          className="rounded-full border px-3 py-1 text-xs font-medium hover:border-indigo-500 aria-pressed:bg-indigo-700 aria-pressed:text-white"
          onClick={() => void generate('generate', term)}>{term}</button>)}
      </div>
    </div>)}
    {busy && <p role="status">Writing…</p>}
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {stale && <p role="status">The entry changed. Generate a fresh suggestion.</p>}
    {current && <>
      <Field label={summary ? 'Suggested summary' : skill ? 'Example sentence' : 'Suggested sentence'}
        value={current.text} rows={summary ? 5 : 3}
        onChange={text => setResult({ ...current, text, notice: undefined })} />
      {skill && <p className="text-sm">Only the skill name goes in Technical Skills. You can copy the sentence for a bullet.</p>}
      {current.notice && <p className="text-sm">{current.notice}</p>}
    </>}
    {(!skill || missing.length > 0 || current) && <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={!target} onClick={() => void generate('generate')}>
        {current ? 'Regenerate' : summary ? 'Suggest a summary' : 'Generate'}
      </button>
      <button type="button" className={button} disabled={!wording.trim()} onClick={() => void generate('humanize')}>Humanize</button>
      {current && <button type="button" className={button + ' bg-indigo-700 text-white'}
        disabled={!current.text.trim() || (skill && !missing.includes(current.keyword ?? ''))} onClick={apply}>
        {skill ? covered.includes(current.keyword ?? '') ? 'Already in skills' : 'Add skill' : 'Apply to resume'}
      </button>}
    </div>}
  </fieldset>;
}
