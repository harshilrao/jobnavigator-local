import { draftSummaryContext } from './draftSummary';
import { useEffect, useRef, useState } from 'react';
import { resumeText } from '@jobnavigator/shared';
import { ResumeSectionSuggestionError, suggestResumeSectionEdit, type CanonicalResume } from '../lib/api';
import { editTargets, type EditTarget, type WordingUpdate } from './ResumeSectionSuggestions';
import type { ResumeWritingSection } from './resumeReviewSections';

const batchSize = 3;
const entryId = (target: EditTarget) => target.id.slice(0, target.id.lastIndexOf(':'));

function availablePoints(draft: CanonicalResume, section: ResumeWritingSection, hasJob = false) {
  const allTargets = editTargets(draft);
  if (section === 'summary') {
    return allTargets.filter(target => target.id === 'summary' && target.original.length <= 5000
      && (hasJob || resumeText(target.original) || target.evidence.some(line => resumeText(line))));
  }
  const visibleEntries = new Set(draft[section].flatMap((entry, index) => {
    if ('name' in entry && !resumeText(entry.name)) return [];
    if ('institution' in entry && !resumeText(entry.institution) && !resumeText(entry.degree)) return [];
    return [`${section}:${index}`];
  }));
  const targets = allTargets.filter(target => visibleEntries.has(entryId(target)));
  const bullets = targets.filter(target => target.kind === 'bullet' && resumeText(target.original));
  const withBullets = new Set(bullets.map(entryId));
  const rewrites = targets.filter(target => {
    const canRewrite = target.kind === 'bullet' || (target.kind === 'description' && !withBullets.has(entryId(target)));
    return canRewrite && target.original.length <= 5000 && Boolean(resumeText(target.original));
  });
  const additions = targets.filter(target => target.id.endsWith(':append')).flatMap(target => {
    const existing = resumeText(target.existingWording).toLowerCase();
    const evidence = target.evidence.map(resumeText).filter(line => line && !existing.includes(line.toLowerCase()));
    return evidence.length ? [{ ...target, evidence }] : [];
  });
  return [...rewrites, ...additions];
}

interface PointSuggestion {
  target: EditTarget;
  text: string;
  notice?: string;
}

function samePoint(current: EditTarget | undefined, generated: EditTarget) {
  return current?.label === generated.label && current.original === generated.original
    && current.existingWording === generated.existingWording
    && (Boolean(current.original) || current.evidence.join('\n') === generated.evidence.join('\n'));
}

export function ResumeAutoSuggestions({ draft, section, documentId, jdText, jobTerms, disabled, onApply }: {
  draft: CanonicalResume;
  section: ResumeWritingSection;
  documentId: string;
  jdText?: string | null;
  jobTerms?: string[];
  disabled: boolean;
  onApply: (update: (draft: CanonicalResume) => WordingUpdate) => void;
}) {
  const [suggestions, setSuggestions] = useState<PointSuggestion[]>([]);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const activeRequest = useRef<AbortController>();
  const nextPoint = useRef(0);
  const points = availablePoints(draft, section, Boolean(jdText?.trim()));
  const context = section === 'summary' && points[0] && jdText
    ? draftSummaryContext(draft.basics, jdText, points[0].evidence, jobTerms)
    : undefined;

  useEffect(() => () => activeRequest.current?.abort(), []);

  const generate = async () => {
    if (disabled || !points.length || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setError('');
    if (section === 'summary') setSuggestions([]);
    setStatus('');

    const start = nextPoint.current % points.length;
    const batch = [...points.slice(start), ...points.slice(0, start)].slice(0, batchSize);
    const results: PointSuggestion[] = [];
    try {
      for (const [index, target] of batch.entries()) {
        setProgress(section === 'summary' ? 'Generating summary…' : `Generating point ${index + 1} of ${batch.length}…`);
        const previous = suggestions.find(suggestion => suggestion.target.id === target.id && samePoint(target, suggestion.target));
        const response = await suggestResumeSectionEdit(documentId, {
          kind: target.kind === 'section' ? 'bullet' : target.kind, original: target.original,
          evidence: context?.evidence ?? (target.kind === 'summary' || !target.original ? target.evidence.join('\n').slice(0, 4000) : ''),
          facts: '', existingWording: target.existingWording?.slice(0, 5000),
          previousSuggestions: previous ? [previous.text] : undefined,
          jdText: context?.jdText || jdText?.trim().slice(0, 6000) || undefined,
          jobTerms: context?.jobTerms,
        }, controller.signal).catch(err => {
          if (section === 'summary' || !(err instanceof ResumeSectionSuggestionError) || err.status !== 422) throw err;
          return undefined;
        });
        if (controller.signal.aborted) return;
        const text = resumeText(response?.text).replace(/^[-*•]\s+/, '');
        if (text && text !== resumeText(target.original)) results.push({ target, text, notice: response?.notice });
      }
      nextPoint.current = start + batch.length;
      setSuggestions(results);
      if (!results.length) setStatus('No new wording found for this section. Edit the section or generate again.');
    } catch (err) {
      if (controller.signal.aborted) return;
      if (results.length) setSuggestions(results);
      setError(err instanceof Error ? err.message : 'Could not generate resume points. Try again.');
    } finally {
      activeRequest.current = undefined;
      if (!controller.signal.aborted) setProgress('');
    }
  };

  const apply = ({ target, text }: PointSuggestion) => {
    onApply(current => {
      const latest = availablePoints(current, section, Boolean(jdText?.trim())).find(point => point.id === target.id);
      if (!latest || !samePoint(latest, target)) return { draft: current };
      return { draft: latest.apply(current, text), replaces: latest.replaces ? [latest.replaces] : undefined };
    });
    setSuggestions(previous => previous.filter(suggestion => suggestion.target.id !== target.id));
    setStatus('Applied to your resume.');
  };

  return (
    <section aria-label="AI suggestions" className="space-y-3">
      {context && <p className="text-sm text-slate-600 dark:text-slate-300">
        {context.focus.length ? 'Job description keywords · ' + context.focus.join(', ')
          : 'The summary will use the job description.'}
      </p>}
      <button type="button" disabled={disabled || Boolean(progress) || !points.length} onClick={() => void generate()}
        className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {section === 'summary' ? 'Suggest a summary' : 'Suggest bullet points'}
      </button>
      {!points.length && <p className="text-sm text-slate-600 dark:text-slate-300">Add a detail to your resume to generate wording.</p>}
      {(progress || status) && <p role="status" className="text-sm text-slate-600 dark:text-slate-300">{progress || status}</p>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {suggestions.length > 0 && <ul className="space-y-2">
        {suggestions.map(suggestion => {
          const { target, text } = suggestion;
          const current = points.find(point => point.id === target.id);
          const stale = !samePoint(current, target);
          return <li key={target.id} className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-900">
            <p className="font-medium">{target.label}</p>
            {target.original && <p className="text-slate-600 dark:text-slate-300"><span className="font-medium">Original wording</span><br />{target.original}</p>}
            {suggestion.notice && <p role="status" className="text-amber-800 dark:text-amber-200">{suggestion.notice}</p>}
            {section === 'summary' ? <label className="grid gap-1">
              Suggested summary
              <textarea aria-label="Suggested summary" className="w-full rounded-lg border p-2 dark:bg-slate-900" rows={6}
                maxLength={5000} disabled={disabled || Boolean(progress) || stale} value={text}
                onChange={event => {
                  const value = event.target.value;
                  setSuggestions(items => items.map(item => item.target.id === target.id
                    ? { ...item, text: value, notice: undefined } : item));
                }} />
              <span className="text-xs">{text.trim().split(/\s+/).filter(Boolean).length} words</span>
            </label> : <p>{text}</p>}
            {stale && <p className="text-slate-600 dark:text-slate-300">This entry changed. Generate a new point to apply it.</p>}
            <button type="button" disabled={disabled || Boolean(progress) || stale || !text.trim()} onClick={() => apply({ ...suggestion, text: text.trim() })}
              className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium disabled:opacity-50 dark:border-slate-600">
              Apply to resume
            </button>
          </li>;
        })}
      </ul>}
    </section>
  );
}
