import { containsJobKeyword } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';
import type { ResumeWordingTopic } from './ResumeSectionSuggestions';

export type ResumeKeywordSection = 'summary' | 'experience' | 'projects' | 'skills' | 'education';
const sections: Array<{ key: ResumeKeywordSection; label: string; guidance: string; pattern: string }> = [
  { key: 'summary', label: 'Summary', guidance: 'Connect your role to relevant tools and work.', pattern: '[Role] with experience using [keyword] to [type of work].' },
  { key: 'experience', label: 'Experience', guidance: 'Describe what you did and include an outcome you can verify.', pattern: '[Action] [specific task] using [keyword] to [outcome or purpose].' },
  { key: 'projects', label: 'Projects', guidance: 'Describe what you built and how it works.', pattern: 'Built [feature] with [keyword] to [what the feature does].' },
  { key: 'skills', label: 'Skills', guidance: 'Group technologies you can discuss in an interview.', pattern: '[Skill category] · [keyword], [related skill].' },
  { key: 'education', label: 'Education', guidance: 'Tie the term to coursework, a capstone, or a qualification.', pattern: 'Applied [keyword] in [course or capstone] to [task].' },
];

function sectionEvidence(resume?: CanonicalResume): Record<ResumeKeywordSection, string[]> {
  return {
    summary: [resume?.basics.summary ?? ''],
    experience: (resume?.experience ?? []).flatMap(role => [role.title, role.description ?? '', ...role.highlights, ...role.technologies]),
    projects: (resume?.projects ?? []).flatMap(project => [project.name, project.description, ...project.highlights, ...project.technologies]),
    skills: (resume?.skills ?? []).map(skill => skill.name),
    education: (resume?.education ?? []).flatMap(entry => [entry.degree, entry.fieldOfStudy ?? '', ...entry.highlights]),
  };
}

export function ResumeKeywordGuide({ keywords, education, source, draft, onWording, onSkills }: {
  keywords: string[];
  education?: string;
  source?: CanonicalResume;
  draft?: CanonicalResume;
  onWording?: (topic: ResumeWordingTopic) => void;
  onSkills?: () => void;
}) {
  const original = sectionEvidence(source);
  const current = sectionEvidence(draft);
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <h3 className="font-semibold">Keywords by resume section</h3>
      {!draft && <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">Terms come from the job posting. Use the ones supported by your experience.</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {sections.map(({ key, label, guidance, pattern }) => {
          const candidates = key === 'education' && education && education.length <= 120
            ? [...new Set([education, ...keywords])] : keywords;
          const supported = (term: string) => [...original[key], ...current[key]].some(line => containsJobKeyword(line, term, true));
          const matches = candidates.filter(term => supported(term) || (key === 'summary'
            ? [...original.experience, ...original.projects, ...original.skills].some(line => containsJobKeyword(line, term, true))
            : key === 'education' && term === education));
          const suggestions = [...new Set([...matches, ...(key === 'education' ? [] : candidates)])].slice(0, 4);
          return (
            <div key={key} className="min-w-0 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <h4 className="text-sm font-semibold">{label}</h4>
              <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-400">{guidance}</p>
              <p className="mt-1 text-xs leading-5 italic text-slate-600 dark:text-slate-400">{pattern}</p>
              <ul className="mt-2 flex flex-wrap gap-1" aria-label={`${label} keyword suggestions`}>
                {suggestions.map(term => {
                  const inDraft = current[key].some(line => containsJobKeyword(line, term, true));
                  const classes = 'max-w-full break-words rounded-md px-2 py-1 text-xs ' + (inDraft
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200');
                  return <li key={term}>{onWording && key !== 'skills'
                    ? <button type="button" aria-label={`Draft wording for ${term} in ${label}`} className={classes + ' hover:underline'}
                      onClick={() => onWording({ keyword: term, hint: guidance, section: key })}>{term}</button>
                    : <span className={'inline-block ' + classes}>{term}</span>}</li>;
                })}
              </ul>
              {!suggestions.length && <p className="mt-2 text-xs text-slate-500">No section-specific terms detected.</p>}
              {key === 'skills' && onSkills && <button type="button" className="mt-2 text-xs font-semibold text-indigo-700 underline dark:text-indigo-300" onClick={onSkills}>Edit categorized skills</button>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
