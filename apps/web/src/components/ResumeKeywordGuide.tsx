import { resumeKeywordEvidence } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';
import { sectionKeywords } from './sectionKeywords';

const sections = [
  { key: 'summary', label: 'Summary', guidance: 'Choose 5–8 relevant terms when available. Connect tools to responsibilities.' },
  { key: 'skills', label: 'Technical Skills', guidance: 'Group relevant tools and methods by category.' },
  { key: 'experience', label: 'Work Experience', guidance: 'Show how you applied a skill and what changed.' },
  { key: 'projects', label: 'Projects', guidance: 'Describe what you built and how it works.' },
  { key: 'education', label: 'Education', guidance: 'Connect coursework or qualifications to the role.' },
] as const;
type Section = typeof sections[number]['key'];

export function ResumeKeywordGuide({ jdText, keywords, education, draft, section, onGenerate }: {
  keywords: string[];
  jdText?: string | null;
  education?: string;
  draft?: CanonicalResume;
  section?: Section;
  onGenerate?: (term: string) => void;
}) {
  const { terms, coverage } = sectionKeywords(jdText ?? '', keywords, draft, education);
  const ordered = [...sections].sort((a, b) => Number(b.key === section) - Number(a.key === section));
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <h3 className="font-semibold">Keywords by resume section</h3>
      {draft && <p className="mt-1 text-sm" aria-live="polite">
        {resumeKeywordEvidence(draft, terms).size} of {terms.length} job terms covered across the resume. This includes optional skills and alternatives. Each section counts its own matches.
      </p>}
      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {ordered.map(({ key, label, guidance }) => {
          const { covered, missing, total, other } = coverage(key);
          if (!total && key !== section) return null;
          const active = section === key;
          return (
            <div key={key} className={'min-w-0 rounded-lg border p-3 ' + (active ? 'border-indigo-500' : 'border-slate-200 dark:border-slate-700')}>
              <h4 className="text-sm font-semibold">{label}</h4>
              <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-400">{guidance}</p>
              {!total ? <p className="text-sm">No section-specific terms detected.</p> : <>
                {draft && <p className="mt-2 text-sm font-medium">{covered.length} of {total} suggested terms covered</p>}
                {[missing, covered].map(group => {
                  if (!group.length) return null;
                  const found = group === covered;
                  const status = found ? 'Covered' : 'Missing';
                  const classes = 'inline-block max-w-full break-words rounded-md px-2 py-1 text-xs ' + (found
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200');
                  return <div key={status} className="mt-2">
                    {draft && <p className="mb-1 text-xs font-medium">{status}</p>}
                    <ul className="flex flex-wrap gap-1" aria-label={label + (draft ? ' ' + status.toLowerCase() : ' keyword suggestions')}>
                      {group.map(term => <li key={term}>{active && onGenerate && term.length <= 100
                        ? <button type="button" className={classes + ' hover:underline'} aria-label={(key === 'skills' && !found ? 'Add skill ' : 'Generate with ') + term}
                          onClick={() => onGenerate(term)}>{term}</button>
                        : <span className={classes}>{term}</span>}</li>)}
                    </ul>
                  </div>;
                })}
              </>}
              {active && key !== 'skills' && onGenerate && other.length > 0 && <details className="mt-2 text-xs">
                <summary className="cursor-pointer">Other posting terms ({other.length})</summary>
                <div className="mt-2 flex flex-wrap gap-2">{other.map(term => <button type="button" key={term}
                  className="rounded border px-2 py-1" aria-label={'Generate with ' + term} onClick={() => onGenerate(term)}>{term}</button>)}</div>
              </details>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
