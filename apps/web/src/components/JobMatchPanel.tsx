import { useEffect, useState } from 'react';
import { matchTarget, type MatchBreakdown } from '@jobnavigator/shared';
import {
  getJobMatch, getJobMatches, scoreJob, type JobView, type MatchReportOutput, type MatchReportView,
} from '@/lib/api';
import { ResumeQualityDetails } from './ResumeQualityDetails';

const categories = { required: 'Required', core: 'Other core skills and duties', preferred: 'Preferred' };
const points = (value: number) => Number(value.toFixed(2));

function KeywordGroups({ match }: { match: MatchBreakdown }) {
  return <div className="space-y-3">
    {Object.entries(categories).map(([key, label]) => {
      const items = match.keywords.filter(item => item.category === key);
      if (!items.length) return null;
      const found = items.filter(item => item.matched);
      const missing = items.filter(item => !item.matched);
      return <section key={key} className="space-y-1.5">
        <h4 className="font-semibold">{label} <span className="font-normal text-slate-500 dark:text-slate-400">· {found.length} of {items.length} matched</span></h4>
        {[{ terms: found, title: 'Matched' }, { terms: missing, title: 'Missing' }].map(({ terms, title }) => {
          return terms.length > 0 && <div key={title} className="flex items-start gap-2">
            <span className="w-14 shrink-0 py-1 text-slate-600 dark:text-slate-300">{title}</span>
            <ul className="flex min-w-0 flex-wrap gap-1">
              {terms.map(item => <li key={item.keyword} className={'break-words rounded-md px-2 py-1 ' + (item.matched
                ? 'bg-teal-50 text-teal-900 dark:bg-teal-950 dark:text-teal-200'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200')}>
                {item.keyword}{item.terms.length > 1 && item.matched && ' · found ' + item.matched}
                {item.uploadOnly && ' · upload only'}
              </li>)}
            </ul>
          </div>;
        })}
      </section>;
    })}
    {match.keywords.some(item => item.uploadOnly) && <p className="text-slate-500 dark:text-slate-400">
      Upload only means the original text mentions the skill. It earns skill credit without adding project experience.
    </p>}
  </div>;
}

function Points({ match }: { match: MatchBreakdown }) {
  return <details className="border-t border-slate-200 pt-3 dark:border-slate-700">
    <summary className="cursor-pointer font-semibold">How the score is calculated</summary>
    <div className="mt-3 space-y-3">
      {match.parts.map(part => <div key={part.label}>
        <div className="flex justify-between gap-3"><span>{part.label}</span>
          <span className="tabular-nums">{points(part.fraction * part.weight)} / {part.weight}</span>
        </div>
        <div className="my-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className="h-full rounded-full bg-teal-600 dark:bg-teal-400" style={{ width: part.fraction * 100 + '%' }} />
        </div>
        {part.gaps.length > 0 && <p className="text-slate-500 dark:text-slate-400">{part.gaps.join(' · ')}</p>}
      </div>)}
      <p className="font-medium">{points(match.earned)} of {match.total} weighted points · {match.score}% rounded down</p>
      <p className="text-slate-500 dark:text-slate-400">Required terms carry three times the weight of other core terms.
        The summary needs at most five core matches. Preferences contribute up to five points.
        Check tenure, work authorization and certification requirements separately.</p>
    </div>
  </details>;
}

function Evidence({ content }: { content: MatchReportOutput }) {
  return <section className="space-y-2">
    <p>{content.fitSummary}</p>
    {content.requiredSkills.map(row => <details key={row.skill} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800">
      <summary className="cursor-pointer">{row.skill} · {categories[row.requirement]} · {row.status === 'partial' ? 'Mentioned' : row.status === 'met' ? 'In experience' : 'Missing'}</summary>
      {row.jdEvidence && <p className="mt-2"><strong>Posting</strong> “{row.jdEvidence}”</p>}
      {row.resumeEvidence && row.resumeEvidence !== 'missing' && <p className="mt-2"><strong>Resume</strong> “{row.resumeEvidence}”</p>}
    </details>)}
    {content.suggestedImprovements.map(text => <p key={text}>{text}</p>)}
  </section>;
}

export function JobMatchPanel({ job, resumeId }: { job: JobView; resumeId: string }) {
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof getJobMatch>>>();
  const match = detail?.match;
  const [report, setReport] = useState<MatchReportView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const uploaded = resumeId !== 'persona';
  useEffect(() => {
    let active = true;
    getJobMatch(job.id, resumeId).then(result => {
      if (active) setDetail(result);
    }).catch(() => { if (active) setError('Could not load the breakdown for this resume.'); });
    if (uploaded) getJobMatches(job.id).then(({ matches }) => {
      const saved = matches.find(m => m.jobId === job.id && m.resumeId === resumeId && m.status === 'complete');
      if (active && saved) setReport(current => current ?? saved);
    }).catch(() => { /* The ATS breakdown is independent of the saved report. */ });
    return () => { active = false; };
  }, [job.id, resumeId, uploaded]);

  async function review() {
    setBusy(true);
    setError('');
    try {
      setReport(await scoreJob(job.id, { resumeId, provider: 'ollama' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate the report.');
    } finally { setBusy(false); }
  }

  const current = report?.jobId === job.id && report.resumeId === resumeId && report.matchScore === match?.score ? report : undefined;
  const evidence = current?.matchReport ?? detail?.evidence;
  return <div className="space-y-3 text-xs leading-relaxed">
    {match === undefined && !error && <p role="status">Checking resume evidence…</p>}
    {match !== undefined && (match?.score == null
      ? <><p>Unscored. A full, open posting and a resume with scorable core skills are needed.</p>
        {match && match.keywords.length > 0 && <KeywordGroups match={match} />}</>
      : <>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xl font-semibold tabular-nums">{match.score}% ATS</span>
          <span className={'workspace-status ' + (match.score >= matchTarget ? 'workspace-status-teal' : 'workspace-status-neutral')}>
            {match.score >= matchTarget ? 'Meets' : 'Below'} {matchTarget}% filter
          </span>
        </div>
        <KeywordGroups match={match} />
        <Points match={match} />
      </>)}
    {match && match.keywords.length > 0 && <details className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
      <summary className="cursor-pointer font-semibold">View matching evidence</summary>
      <p className="text-slate-600 dark:text-slate-300">
        {current ? 'Quotes selected with ' + current.model + ' and checked against the source text.'
          : 'These quotes come directly from the posting and your selected resume or profile.'}
      </p>
      {evidence && <Evidence content={evidence} />}
      {uploaded && !current && <div className="space-y-2">
        <p>Optionally ask Ollama to select quotes and save a report for this resume. Your job match stays the same.</p>
        <button type="button" disabled={busy} onClick={review}
          className="rounded-lg border border-indigo-300 px-3 py-2 font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-60 dark:text-indigo-200 dark:hover:bg-indigo-950">
          {busy ? 'Checking quotes…' : 'Review evidence with Ollama'}
        </button>
      </div>}
    </details>}
    {detail?.quality && <ResumeQualityDetails quality={detail.quality} />}
    {!match?.keywords.length && (detail || error) && !!job.derivedSkills?.length && (
      <p>Skills mentioned in the posting · {job.derivedSkills.join(' · ')}</p>
    )}
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
  </div>;
}
