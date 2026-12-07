import { useMemo } from 'react';
import { resumeKeywordEvidence, type JobKeywordCoverage } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';
import type { ResumeWordingTopic } from './ResumeSectionSuggestions';

const keywordStates = [
  { name: 'Covered', classes: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' },
  { name: 'Missing from draft', classes: 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
  { name: 'Needs source evidence', classes: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200' },
  { name: 'In draft · added in review', classes: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' },
] as const;
const wordingButton = 'mt-1 inline-block text-sm font-semibold text-indigo-700 underline dark:text-indigo-300';

export function ResumeKeywordCoverage({
  report, reviewedResume, onDraftWording,
}: { report: JobKeywordCoverage; reviewedResume?: CanonicalResume; onDraftWording?: (topic: ResumeWordingTopic) => void }) {
  const entries = useMemo(() => {
    if (!reviewedResume) return report.keywords;
    const evidence = resumeKeywordEvidence(reviewedResume, report.keywords.map(item => item.keyword));
    return report.keywords.map(item => ({ ...item, draft: evidence.get(item.keyword) ?? null }));
  }, [report, reviewedResume]);
  const covered = entries.filter(item => item.draft).length;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900 dark:text-slate-50">ATS keyword coverage</h3>
        {entries.length > 0 && (
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200" aria-live="polite">
            {covered} of {entries.length} detected terms covered
          </p>
        )}
      </div>
      {entries.length ? (
        <>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Compare the terms found in the posting with the evidence in your source resume and current draft.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
                <tr>
                  <th className="pb-2 pr-3 font-medium" scope="col">Job term</th>
                  <th className="pb-2 pr-3 font-medium" scope="col">Coverage</th>
                  <th className="pb-2 pr-3 font-medium" scope="col">Original resume</th>
                  <th className="pb-2 font-medium" scope="col">Current draft</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {entries.map(({ keyword, priority, source, draft }) => {
                  const status = keywordStates[draft ? (source ? 0 : 3) : (source ? 1 : 2)];
                  return (
                    <tr key={keyword} className="align-top">
                      <th className="py-3 pr-3 font-medium text-slate-900 dark:text-slate-100" scope="row">
                        {keyword}
                        {priority && <span className="block text-xs font-normal text-slate-500">{priority}</span>}
                        {!draft && onDraftWording && <button type="button" className={wordingButton + ' block'} onClick={() => onDraftWording({ keyword })}>Draft wording</button>}
                      </th>
                      <td className="py-3 pr-3">
                        <span className={'inline-block rounded px-2 py-1 text-xs font-medium ' + status.classes}>
                          {priority === 'Critical' && !source && !draft ? 'Skill gap' : status.name}
                        </span>
                      </td>
                      {[source, draft].map((evidence, index) => (
                        <td key={index} className="py-3 pr-3 text-slate-600 dark:text-slate-400">
                          {evidence ? (
                            <>
                              <span className="block text-xs font-medium">{evidence.section}</span>
                              {evidence.excerpt}
                            </>
                          ) : '—'}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          No distinct skill terms were detected in this posting. Review the job requirements alongside your resume.
        </p>
      )}
    </section>
  );
}
