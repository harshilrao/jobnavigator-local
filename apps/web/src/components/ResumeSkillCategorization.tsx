import { useEffect, useRef, useState } from 'react';
import { resumeSkillCategory, uniqueResumeSkills } from '@jobnavigator/shared';
import { suggestResumeSkillCategories, type CanonicalResume } from '../lib/api';
import { ResumeSkillGroups } from './ResumeSkillGroups';
import type { WordingUpdate } from './editTargets';

const skillNames = (skills: CanonicalResume['skills']) => uniqueResumeSkills(skills).map(skill => skill.name);

export function ResumeSkillCategorization({ draft, documentId, disabled, onApply, jdText }: {
  jdText?: string | null;
  draft: CanonicalResume;
  documentId: string;
  disabled: boolean;
  onApply: (update: (draft: CanonicalResume) => WordingUpdate) => void;
}) {
  const request = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ source: string; skills: CanonicalResume['skills'] }>();
  const names = skillNames(draft.skills);
  const source = JSON.stringify(draft.skills);
  const stale = result && result.source !== source;
  useEffect(() => () => request.current?.abort(), []);

  const generate = async () => {
    if (disabled || request.current || !names.length) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const { skills } = await suggestResumeSkillCategories(documentId, names, controller.signal, draft.skills, jdText);
      if (controller.signal.aborted) return;
      const categories = new Map(skills.map(skill => [skill.name, resumeSkillCategory(skill.category)]));
      setResult({ source, skills: uniqueResumeSkills(draft.skills).map(skill => ({
        ...skill, category: categories.get(skill.name) || skill.category,
      })) });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not categorize skills.');
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <section aria-label="Technical skill categories" className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <h3 className="font-semibold">Current skill categories</h3>
      <ResumeSkillGroups skills={draft.skills} />
      <button type="button" disabled={disabled || busy || !names.length} onClick={() => void generate()}
        className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? 'Categorizing skills…' : 'Auto categorize skills'}
      </button>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {result && !stale && <>
        <h3 className="font-semibold">Suggested categories</h3>
        <ResumeSkillGroups skills={result.skills} />
        <button type="button" disabled={disabled || busy} className="rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50"
          onClick={() => {
            onApply(current => {
              if (result.source !== JSON.stringify(current.skills)) return { draft: current };
              const categories = new Map(result.skills.map(skill => [skill.name, skill.category]));
              const skills = uniqueResumeSkills(current.skills).map(skill => ({ ...skill, category: categories.get(skill.name) ?? skill.category }));
              return { draft: { ...current, skills }, replaces: ['skills'] };
            });
            setResult(undefined);
          }}>
          Apply categories
        </button>
      </>}
    </section>
  );
}
