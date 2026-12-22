import type { ResumeQuality } from '@jobnavigator/shared';

export function ResumeQualityDetails({ quality, showGaps = true }: { quality: ResumeQuality; showGaps?: boolean }) {
  return <details className="mt-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
    <summary className="cursor-pointer font-medium">Resume quality {quality.score}%</summary>
    <p className="mt-2 text-slate-600 dark:text-slate-300">
      This checks the resume on its own. It has no effect on job ranking or the ATS filter.
      Each role or project earns credit for a description or bullet of at least five words.
      Completeness checks for missing details, unfinished text and invalid dates.
    </p>
    {quality.parts.map(part => <div key={part.label} className="mt-2">
      <div className="flex justify-between gap-2">
        <span>{part.label}</span>
        <span className="tabular-nums">{Number((part.fraction * part.weight).toFixed(2))} / {part.weight}</span>
      </div>
      {showGaps && part.gaps.map((gap, i) => <p key={i} className="text-slate-600 dark:text-slate-300">{gap}</p>)}
    </div>)}
  </details>;
}
