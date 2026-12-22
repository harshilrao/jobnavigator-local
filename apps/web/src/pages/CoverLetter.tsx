import { useTabReturn } from '@/layout/WorkspaceTabs';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { DocumentPreview } from '../components/TemplatePreview';
import {
  approveGeneratedDocument,
  exportGeneratedDocument,
  generateCoverLetterAsync,
  getAuthToken,
  getCoverLetterResult,
  getDocuments,
  getJob,
  getJobMatches,
  listCoverLetterTemplates,
  listGeneratedDocuments,
  pollJobResult,
  type CoverLetterAsyncInput,
  type CoverLetterTemplateView,
  type GeneratedCoverLetterResponse,
  type JobView,
  type MatchReportView,
} from '../lib/api';

interface ResumeOption {
  id: string;
  label: string;
  originalId: string;
}

const control = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const label = 'block space-y-1.5 text-sm font-medium text-slate-700 dark:text-slate-200';
const primary = 'inline-flex justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:pointer-events-none disabled:opacity-50';
const secondary = 'rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';

function coverLetterError(value: unknown, fallback: string) {
  return value instanceof Error ? value.message : fallback;
}

export function CoverLetterPage() {
  const { jobId } = useParams<{ jobId: string }>();
  return jobId ? <CoverLetterWorkspace key={jobId} jobId={jobId} /> : null;
}

function CoverLetterWorkspace({ jobId }: { jobId: string }) {
  const [searchParams] = useSearchParams();
  const requestedResume = searchParams.get('resume');
  const requestedMatch = searchParams.get('match');
  const [job, setJob] = useState<JobView>();
  const [optionsVersion, refreshOptions] = useState(0);
  const [resumes, setResumes] = useState<ResumeOption[]>([]);
  const [reports, setReports] = useState<MatchReportView[]>([]);
  const [templates, setTemplates] = useState<CoverLetterTemplateView[]>([]);
  const [resumeId, setResumeId] = useState('');
  const [matchId, setMatchId] = useState('');
  const [result, setResult] = useState<GeneratedCoverLetterResponse>();
  const [approved, setApproved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'generating' | 'approving' | 'exporting'>();
  const [progress, setProgress] = useState('Generating your cover letter…');
  const [error, setError] = useState<string>();

  useTabReturn(() => {
    if (!loading && !resumes.length) refreshOptions(version => version + 1);
  });

  useEffect(() => {
    let active = true;
    void Promise.all([
      getJob(jobId, getAuthToken()),
      getDocuments(),
      listGeneratedDocuments(jobId),
      listCoverLetterTemplates(),
      getJobMatches(jobId).catch(() => ({ matches: [] })),
    ]).then(([selectedJob, originals, generated, layouts, matches]) => {
      if (!active) return;
      const approvedResumes = generated.flatMap((doc): ResumeOption[] => {
        const resume = doc.canonicalContent;
        if (doc.type !== 'resume' || doc.status === 'draft' || !('basics' in resume)) return [];
        const date = new Date(doc.updatedAt).toLocaleDateString();
        return [{ id: doc.id, originalId: doc.originalResumeId, label: `Approved tailored resume · ${resume.basics.name} · ${date}` }];
      });
      const uploaded = originals
        .filter(doc => doc.documentType === 'resume' && doc.textExtractionStatus === 'complete')
        .map(doc => ({ id: doc.id, originalId: doc.id, label: doc.originalFilename }));
      const options = [...approvedResumes, ...uploaded];
      const selected = options.find(option => option.id === requestedResume) ?? options[0];
      const availableReports = matches.matches.filter(report => report.status === 'complete');
      setJob(selectedJob);
      setResumes(options);
      setTemplates(layouts);
      setReports(availableReports);
      setResumeId(selected?.id ?? '');
      setMatchId(availableReports.find(report => report.id === requestedMatch && report.resumeId === selected?.originalId)?.id ?? '');
    }).catch(err => {
      if (active) setError(coverLetterError(err, 'Could not load cover letter options'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [jobId, requestedResume, requestedMatch, optionsVersion]);

  const selectedResume = resumes.find(option => option.id === resumeId);
  const eligibleReports = reports.filter(report => report.resumeId === selectedResume?.originalId);
  const defaultTemplate = templates.find(template => template.isDefault && !template.isSystem)
    ?? templates.find(template => template.isSystem)
    ?? templates[0];

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resumeId || busy) return;
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? '').trim() || undefined;
    setBusy('generating');
    setProgress('Generating your cover letter…');
    setError(undefined);
    try {
      const { runId } = await generateCoverLetterAsync({
        resumeId,
        jobId,
        templateId: field('templateId') ?? defaultTemplate?.id,
        voiceId: field('voiceId'),
        length: (field('length') ?? 'standard') as CoverLetterAsyncInput['length'],
        recipientName: field('recipientName'),
        recipientTitle: field('recipientTitle'),
        companyAddress: field('companyAddress'),
        instructions: field('instructions'),
        matchReportId: eligibleReports.some(report => report.id === matchId) ? matchId : undefined,
      });
      const completed = await pollJobResult(getCoverLetterResult, runId, {
        onProgress: status => {
          if (status === 'pending') setProgress('Waiting for the writing model…');
          if (status === 'running') setProgress('Generating your cover letter…');
        },
      });
      if (completed.status === 'failed' || !completed.result) {
        throw new Error(completed.error || 'No cover letter was generated');
      }
      setResult(completed.result);
      setApproved(false);
    } catch (err) {
      setError(coverLetterError(err, 'Could not generate the cover letter'));
    } finally {
      setBusy(undefined);
    }
  }

  async function approve() {
    if (!result || busy) return;
    setBusy('approving');
    setError(undefined);
    try {
      await approveGeneratedDocument(result.generatedDocumentId);
      setApproved(true);
    } catch (err) {
      setError(coverLetterError(err, 'Could not approve the cover letter'));
    } finally {
      setBusy(undefined);
    }
  }

  async function download(format: 'pdf' | 'docx' | 'html') {
    if (!result || busy) return;
    setBusy('exporting');
    setError(undefined);
    try {
      const { blob, fileName } = await exportGeneratedDocument(result.generatedDocumentId, { format });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(coverLetterError(err, 'Could not export the cover letter'));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <Link to="/jobs" className="text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">Back to jobs</Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Cover letter</h1>
        {job && <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">{job.title}{job.companyName && ` · ${job.companyName}`}</p>}
      </header>

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
      {loading && <p role="status" className="layer-panel p-5 text-sm">Loading cover letter options…</p>}
      {!loading && job && !resumes.length && (
        <p className="layer-panel p-5 text-sm">Upload a readable resume in <Link to="/documents" className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Documents</Link> to generate a cover letter.</p>
      )}

      {!loading && job && resumes.length > 0 && (
        <form onSubmit={generate} hidden={Boolean(result)} className="layer-panel p-5 sm:p-7">
          <fieldset disabled={Boolean(busy)} className="space-y-5">
            <label className={label}><span>Source resume</span>
              <select value={resumeId} onChange={event => { setResumeId(event.target.value); setMatchId(''); }} className={control}>
                {resumes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
            {eligibleReports.length > 0 && (
              <label className={label}><span>Match report</span>
                <select value={matchId} onChange={event => setMatchId(event.target.value)} className={control}>
                  <option value="">Use job description only</option>
                  {eligibleReports.map(report => <option key={report.id} value={report.id}>{report.matchScore == null ? 'Unscored' : report.matchScore + '% ATS'} · {new Date(report.generatedAt).toLocaleDateString()}</option>)}
                </select>
              </label>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={label}><span>Voice</span>
                <select name="voiceId" className={control}>
                  <option value="">Account default</option>
                  <option value="professional">Professional</option>
                  <option value="enthusiastic">Enthusiastic</option>
                  <option value="confident">Confident</option>
                  <option value="conversational">Conversational</option>
                </select>
              </label>
              <label className={label}><span>Length</span>
                <select name="length" defaultValue="standard" className={control}>
                  <option value="concise">Concise · 150–200 words</option>
                  <option value="standard">Standard · 225–300 words</option>
                  <option value="detailed">Detailed · 325–400 words</option>
                </select>
              </label>
            </div>
            {templates.length > 1 && (
              <label className={label}><span>Template</span>
                <select name="templateId" defaultValue={defaultTemplate?.id} className={control}>
                  {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
              </label>
            )}
            <details className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <summary className="cursor-pointer text-sm font-semibold">Recipient and writing preferences</summary>
              <div className="mt-4 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className={label}><span>Recipient name</span><input name="recipientName" maxLength={150} className={control} placeholder="Hiring Manager" /></label>
                  <label className={label}><span>Recipient title</span><input name="recipientTitle" maxLength={150} className={control} /></label>
                </div>
                <label className={label}><span>Company address</span><textarea name="companyAddress" rows={2} maxLength={300} className={control} /></label>
                <label className={label}><span>Writing instructions</span><textarea name="instructions" rows={3} maxLength={4000} className={control} /></label>
              </div>
            </details>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className={primary} disabled={!resumeId || !job.description?.trim()}>Generate cover letter</button>
              {busy === 'generating' && <span role="status" className="text-sm text-slate-600 dark:text-slate-400">{progress}</span>}
              {!job.description?.trim() && <span className="text-sm text-slate-600 dark:text-slate-400">This job needs a description to generate a letter.</span>}
            </div>
          </fieldset>
        </form>
      )}

      {result && (
        <section className="layer-panel space-y-4 p-5 sm:p-7" aria-labelledby="cover-letter-review">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="cover-letter-review" className="text-xl font-semibold">{approved ? 'Approved cover letter' : 'Review cover letter'}</h2>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => { setResult(undefined); setError(undefined); }} className={secondary} disabled={Boolean(busy)}>New draft</button>
              {!approved && <button onClick={() => void approve()} className={primary} disabled={Boolean(busy)}>{busy === 'approving' ? 'Approving…' : 'Approve letter'}</button>}
              {approved && <Link to={`/applications/${jobId}?coverLetter=${result.generatedDocumentId}`} className={primary}>Open application</Link>}
            </div>
          </div>
          <DocumentPreview html={result.htmlPreview} title="Cover letter preview" />
          {approved && (
            <div className="flex flex-wrap gap-2">
              {(['pdf', 'docx', 'html'] as const).map(format => (
                <button key={format} onClick={() => void download(format)} className={secondary} disabled={Boolean(busy)}>Download {format.toUpperCase()}</button>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
