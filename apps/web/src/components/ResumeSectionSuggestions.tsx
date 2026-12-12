import { useEffect, useRef, useState } from 'react';
import { summaryContext, containsJobKeyword, experienceHeading, parseResumeSectionWording, removeResumeHighlight, roleTitle } from '@jobnavigator/shared';
import { ResumeSectionSuggestionError, suggestResumeSectionEdit, type CanonicalResume } from '../lib/api';
import type { ResumeWritingSection } from './resumeReviewSections';

export interface ResumeWordingTopic {
  hint?: string;
  keyword?: string;
  targetId?: string;
  section?: ResumeWritingSection;
}

export type WordingUpdate = { draft: CanonicalResume; replaces?: string[] };

export type EditTarget = {
  id: string;
  label: string;
  kind: 'summary' | 'description' | 'bullet' | 'section';
  original: string;
  evidence: string[];
  existingWording?: string;
  apply: (draft: CanonicalResume, text: string) => CanonicalResume;
  remove?: (draft: CanonicalResume) => WordingUpdate;
  entries?: EditTarget[];
  replaces?: string;
};

type WordingResult = {
  notice?: string;
  texts: string[];
  original: string;
  label: string;
  previousSuggestions: string[][];
};

export function editTargets(resume: CanonicalResume, source?: CanonicalResume) {
  const details = (entry: { description?: string; highlights: string[]; technologies?: string[]; fieldOfStudy?: string } | undefined) =>
    entry ? [entry.description ?? '', entry.fieldOfStudy ?? '', ...entry.highlights, ...(entry.technologies ?? [])].filter(Boolean) : [];
  const targets: EditTarget[] = [{
    id: 'summary', label: 'Professional summary', kind: 'summary',
    original: resume.basics.summary ?? '', replaces: 'summary',
    evidence: [source?.basics.summary ?? '', ...resume.experience.flatMap(role => [roleTitle(role.title, role.company), role.company, ...details(role)]),
      ...resume.projects.flatMap(project => [project.name, ...details(project)]), ...resume.skills.map(skill => skill.name)].filter(Boolean),
    apply: (draft: CanonicalResume, text: string): CanonicalResume => ({ ...draft, basics: { ...draft.basics, summary: text } }),
  }];
  for (const section of ['experience', 'projects', 'education'] as const) {
    const entries: EditTarget[] = [];
    const start = targets.length;
    resume[section].forEach((entry, index) => {
      const name = 'name' in entry ? entry.name : 'institution' in entry ? entry.institution : Object.values(experienceHeading(entry.title, entry.company)).filter(Boolean).join(', ');
      const label = name || `Entry ${index + 1}`;
      const originalEntry = source?.[section][index];
      const sameEntry = originalEntry && ('name' in entry
        ? 'name' in originalEntry && entry.name === originalEntry.name
        : 'institution' in entry ? 'institution' in originalEntry && entry.institution === originalEntry.institution
        : 'company' in originalEntry && entry.company === originalEntry.company
          && roleTitle(entry.title, entry.company) === roleTitle(originalEntry.title, originalEntry.company));
      const evidence = [...new Set([...details(entry), ...details(sameEntry ? originalEntry : undefined)])];
      const apply = (draft: CanonicalResume, patch: { description?: string; highlights?: string[] }) => {
        if (section === 'experience') {
          return { ...draft, experience: draft.experience.map((role, at) => at === index ? { ...role, ...patch } : role) };
        }
        if (section === 'education') {
          return { ...draft, education: draft.education.map((item, at) =>
            at === index ? { ...item, highlights: patch.highlights ?? item.highlights } : item) };
        }
        return { ...draft, projects: draft.projects.map((project, at) => at === index ? { ...project, ...patch } : project) };
      };
      const description = 'description' in entry ? entry.description?.trim() ?? '' : '';
      const original = [description, ...entry.highlights.filter(bullet => bullet.trim()).map(bullet => '- ' + bullet.trim())].filter(Boolean).join('\n');
      const field = `${section}[${index}].`;
      if (original) {
        const whole: EditTarget = {
          id: `${section}:${index}:whole`, label: `${label} — Whole entry`, kind: 'section',
          original, evidence, replaces: field, apply: (draft, text) => {
            const wording = parseResumeSectionWording(text);
            return apply(draft, section === 'education' && wording.description
              ? { highlights: [wording.description, ...wording.highlights] } : wording);
          },
        };
        entries.push(whole);
        targets.push(whole);
      }
      if (section !== 'education') targets.push({
        id: `${section}:${index}:description`, label: `${label} — Description`, kind: 'description',
        original: description, evidence, existingWording: entry.highlights.join('\n'),
        replaces: field + 'description', apply: (draft, description) => apply(draft, { description }),
      });
      targets.push({
        id: `${section}:${index}:append`, label: `${label} — New bullet`, kind: 'bullet', original: '', evidence, existingWording: original,
        apply: (draft, text) => apply(draft, { highlights: [...draft[section][index].highlights, text] }),
      });
      entry.highlights.forEach((bullet, position) => {
        if (!bullet.trim()) return;
        targets.push({
          id: `${section}:${index}:${position}`, label: `${label} — Bullet ${position + 1}`,
          kind: 'bullet', original: bullet, evidence,
          existingWording: [description, ...entry.highlights.filter((_, index) => index !== position)].filter(Boolean).join('\n'),
          replaces: field + `highlights[${position}]`,
          apply: (draft, text) => apply(draft, { highlights: draft[section][index].highlights.map((value, at) => at === position ? text : value) }),
          remove: draft => {
            const current = draft[section][index];
            const description = 'description' in current ? current.description : undefined;
            const patch = removeResumeHighlight({ description, highlights: current.highlights }, position);
            const replaces = patch.highlights.flatMap((value, at) => value === current.highlights[at] ? [] : [field + `highlights[${at}]`]);
            if (patch.description !== description) replaces.push(field + 'description');
            return { draft: apply(draft, patch), replaces };
          },
        });
      });
    });
    if (entries.length) {
      targets.splice(start, 0, {
        id: `${section}:all`, label: `Entire ${section[0].toUpperCase() + section.slice(1)} section`,
        kind: 'section', evidence: [], entries, original: entries.map(entry => entry.label + '\n' + entry.original).join('\n\n'),
        apply: draft => draft,
      });
    }
  }
  return targets;
}

const control = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-900';

export function ResumeSectionSuggestions({ draft, source, documentId, topic, jdText, jobTerms, disabled, onApply, onClose }: {
  draft: CanonicalResume;
  source?: CanonicalResume;
  documentId: string;
  topic: ResumeWordingTopic;
  jdText?: string | null;
  jobTerms?: string[];
  disabled: boolean;
  onApply: (update: (draft: CanonicalResume) => WordingUpdate) => void;
  onClose: () => void;
}) {
  const targets = editTargets(draft, source).filter(target => !topic.section
    || target.id === topic.section || target.id.startsWith(topic.section + ':'));
  const [targetId, setTargetId] = useState(() => {
    if (topic.targetId && targets.some(target => target.id === topic.targetId)) return topic.targetId;
    if (topic.section === 'summary') return 'summary';
    const keyword = topic.keyword;
    if (keyword) {
      const match = targets.find(target => target.kind === 'bullet' && containsJobKeyword(target.original, keyword, true))
        ?? targets.find(target => target.kind !== 'section' && containsJobKeyword(target.original, keyword, true))
        ?? targets.find(target => target.id.endsWith(':append') && target.evidence.some(line => containsJobKeyword(line, keyword, true)));
      if (match) return match.id;
      return targets.find(target => target.id.endsWith(':append'))?.id ?? targets[0]?.id ?? '';
    }
    if (topic.hint || topic.section) {
      return targets.find(target => target.original.trim() && !target.entries)?.id ?? targets[0]?.id ?? '';
    }
    return targets.find(target => target.entries)?.id ?? 'summary';
  });
  const [facts, setFacts] = useState('');
  const [manual, setManual] = useState(false);
  const [manualText, setManualText] = useState('');
  const [result, setResult] = useState<WordingResult>();
  const activeRequest = useRef<AbortController>();
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [usedJobDescription, setUsedJobDescription] = useState(false);
  const [error, setError] = useState('');
  const panel = useRef<HTMLElement>(null);
  const target = targets.find(item => item.id === targetId);
  const changed = result && (target?.original !== result.original || target?.label !== result.label);

  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'nearest' });
    panel.current?.focus({ preventScroll: true });
  }, []);

  const generate = async (fromJobDescription = false) => {
    if (!target || disabled || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setUsedJobDescription(fromJobDescription);
    setError('');
    const texts: string[] = [];
    const skipped: string[] = [];
    let notice: string | undefined;
    const entries = target.entries ?? [target];
    const previousSuggestions = entries.map((_, index) => changed ? [] : result?.previousSuggestions[index] ?? []);
    try {
      const keyword = topic.keyword?.slice(0, 100);
      for (const [index, entry] of entries.entries()) {
        if (controller.signal.aborted) return;
        if (entry.original.length > 5000) throw new Error(entry.label + ' exceeds 5,000 characters. Rewrite its individual bullets or shorten the entry.');
        setProgress(entries.length > 1 ? `Rewriting ${index + 1} of ${entries.length}: ${entry.label}` : 'Rewriting ' + entry.label);
        const entryFacts = target.entries ? '' : facts.trim();
        // A rewrite of existing wording uses that wording as its evidence. A new
        // field or keyword suggestion can draw on the selected entry's other facts.
        const rewriteExisting = entry.original.trim() && !keyword && (topic.targetId || target.entries);
        const evidence = entryFacts || rewriteExisting ? [] : keyword
          ? [...entry.evidence.filter(line => containsJobKeyword(line, keyword, true)),
            ...entry.evidence.filter(line => !containsJobKeyword(line, keyword, true))]
          : entry.evidence;
        const context = entry.kind === 'summary' && jdText
          ? summaryContext(jdText, entry.evidence, jobTerms, keyword)
          : undefined;
        const response = await suggestResumeSectionEdit(documentId, {
          kind: entry.kind, original: entry.original, evidence: context?.evidence ?? evidence.join('\n').slice(0, 4000),
          facts: entryFacts, existingWording: entry.existingWording?.slice(0, 5000),
          previousSuggestions: previousSuggestions[index].length ? previousSuggestions[index] : undefined,
          hint: target.entries
            ? ('Use varied opening verbs where natural. Recent openings: ' + texts.flatMap(text =>
              [...text.matchAll(/^[-*•]\s+(\p{L}+)/gmu)].map(match => match[1]),
            ).slice(-12).join(', ')).slice(0, 500)
            : topic.hint?.slice(0, 500),
          keyword: target.entries ? undefined : keyword,
          jdText: context?.jdText ?? (fromJobDescription ? jdText?.trim().slice(0, 6000) : undefined),
          jobTerms: context?.jobTerms,
        }, controller.signal).catch(err => {
          if (!target.entries || !(err instanceof ResumeSectionSuggestionError) || err.status !== 422) throw err;
          skipped.push(entry.label);
          return undefined;
        });
        if (!response) {
          texts.push(result && !changed ? result.texts[index] : entry.original);
          continue;
        }
        notice = response.notice;
        texts.push(response.text);
        previousSuggestions[index] = [...previousSuggestions[index], response.text].slice(-3);
      }
      setResult({ texts, notice, previousSuggestions, original: target.original, label: target.label });
      if (skipped.length) setError(`Kept the previous wording for ${skipped.join(', ')}. You can edit it below.`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Could not draft wording.';
      if (result) {
        setError(message);
      } else if (target.entries) {
        const remaining = target.entries.slice(texts.length).map(entry => entry.original);
        setResult({ texts: [...texts, ...remaining], previousSuggestions, original: target.original, label: target.label });
        setError(`${message} The remaining entries are ready to edit below.`);
      } else {
        setError(message);
        setManualText(target.original);
        setManual(true);
      }
    } finally {
      activeRequest.current = undefined;
      setProgress('');
      setBusy(false);
    }
  };

  // Direct actions start once after mount. A generic section picker waits for a selection.
  const initialRewrite = useRef(topic.targetId && target?.id === topic.targetId
    ? () => generate(Boolean(jdText?.trim())) : undefined);
  useEffect(() => {
    const timer = window.setTimeout(() => initialRewrite.current?.(), 0);
    return () => {
      window.clearTimeout(timer);
      activeRequest.current?.abort();
    };
  }, []);

  const applyWording = (texts: string[]) => {
    if (!target) return;
    onApply(current => {
      const latest = editTargets(current, source).find(item => item.id === target.id);
      if (!latest || latest.original !== target.original || latest.label !== target.label) return { draft: current };
      let draft = current;
      const replaces: string[] = [];
      for (const [index, entry] of (latest.entries ?? [latest]).entries()) {
        const text = texts[index].trim();
        if (text === entry.original.trim()) continue;
        if (!text && entry.remove) {
          const removal = entry.remove(draft);
          draft = removal.draft;
          replaces.push(...(removal.replaces ?? []));
        } else {
          draft = entry.apply(draft, text);
          if (entry.replaces) replaces.push(entry.replaces);
        }
      }
      return { draft, replaces };
    });
    onClose();
  };

  const hasSuggestion = result?.previousSuggestions.some(attempts => attempts.length > 0);
  const requestWording = (
    <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50"
      disabled={busy || disabled || !target} onClick={() => void generate(Boolean(result && usedJobDescription))}>
      {hasSuggestion ? (busy ? 'Regenerating…' : 'Regenerate')
        : busy ? 'Drafting wording…' : facts.trim() ? 'Draft from my notes' : 'Suggest from my resume'}
    </button>
  );

  return (
    <section ref={panel} tabIndex={-1} aria-labelledby="resume-wording-title" className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <div className="flex items-start justify-between gap-2">
        <h3 id="resume-wording-title" className="font-semibold">{topic.keyword ? `Draft wording for ${topic.keyword}` : 'Review AI wording'}</h3>
        <button type="button" className="text-sm text-indigo-700 dark:text-indigo-300" onClick={onClose}>Close</button>
      </div>
      {topic.hint && <p className="text-sm text-slate-600 dark:text-slate-300">{topic.hint}</p>}
      {targets.length > 1 && <label className="grid gap-1 text-sm font-medium">
        Resume section
        <select className={control} value={targetId} disabled={busy || disabled} onChange={event => {
          setTargetId(event.target.value);
          setManual(false);
          setFacts('');
          setError('');
          setResult(undefined);
        }}>
          {!targetId && <option value="">Choose a section with content to edit</option>}
          {targets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      {target?.original && <p className="whitespace-pre-wrap text-sm"><strong>Current wording</strong><br />{target.original}</p>}
      {manual && <label className="grid gap-1 text-sm font-medium">
        What did you actually do?
        <textarea className={control} rows={3} maxLength={2500} value={facts} disabled={busy || disabled}
          placeholder={topic.keyword ? `Where did you use ${topic.keyword}, what did you do with it, and what was the result?`
            : 'Describe what you did, the tools you used, and any result you can verify.'}
          onChange={event => { setFacts(event.target.value); setResult(undefined); }} />
      </label>}
      <div className="flex flex-wrap gap-2">
        {!result && requestWording}
        {!result && jdText?.trim() && <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50"
          disabled={busy || disabled || !target} onClick={() => void generate(true)}>Suggest from JD</button>}
        {!manual && !result && target && <button type="button" className="px-3 py-2 text-sm font-medium" disabled={busy || disabled}
          onClick={() => {
            if (target.entries) {
              setResult({ texts: target.entries.map(entry => entry.original), previousSuggestions: [], original: target.original, label: target.label });
            } else {
              setManualText(target.original);
              setManual(true);
            }
          }}>Edit manually</button>}
        {target?.original.trim() && !target.entries && <button type="button" className="px-3 py-2 text-sm font-medium text-red-700 dark:text-red-300"
          disabled={busy || disabled} onClick={() => applyWording([''])}>Delete from draft</button>}
      </div>
      {busy && <p role="status" className="text-sm text-indigo-700 dark:text-indigo-300">{progress}</p>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {manual && !result && (
        <div className="space-y-2">
          <label className="grid gap-1 text-sm font-medium">
            Manual wording
            <textarea className={control} rows={3} maxLength={3000} value={manualText} disabled={busy || disabled}
              onChange={event => setManualText(event.target.value)} />
          </label>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50"
            disabled={busy || disabled || !manualText.trim()} onClick={() => applyWording([manualText])}>Apply manual wording</button>
        </div>
      )}
      {result && (
        <div className="space-y-2">
          {target?.kind === 'section' && <p className="text-sm text-slate-600 dark:text-slate-300">Start bullet lines with a dash. Other lines become the description.</p>}
          {result.notice && <p role="status" className="text-sm text-amber-800 dark:text-amber-200">{result.notice}</p>}
          {result.texts.map((text, index) => (
            <label key={index} className="grid gap-1 text-sm font-medium">
              {target?.entries?.[index] ? 'Suggested wording · ' + target.entries[index].label : 'Suggested wording'}
              <textarea className={control} rows={target?.kind === 'section' ? 6 : 3} value={text} disabled={busy || disabled}
                onChange={event => setResult({ ...result, notice: undefined, texts: result.texts.map((value, at) => at === index ? event.target.value : value) })} />
            </label>
          ))}
          {changed && <p role="status" className="text-sm">This section changed. Draft new wording before applying it.</p>}
          <div className="flex flex-wrap gap-2">
            {requestWording}
            <button type="button" className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              disabled={busy || disabled || changed || result.texts.some(text => !text.trim())} onClick={() => applyWording(result.texts)}>
              {target?.kind === 'section' ? 'Apply section to draft' : target?.original ? 'Apply wording to draft' : 'Add to draft'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
