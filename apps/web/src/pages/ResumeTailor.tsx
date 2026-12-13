import { useTabReturn } from '@/layout/WorkspaceTabs';
import { useState, useEffect, useMemo } from 'react';
import { reviewResumeFacts, findJobKeywords, normalizeResumeEducation, renderDocumentTemplate, resumeEntry, resumeSummary, resumeText, uniqueResumeSkills } from '@jobnavigator/shared';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  getJob,
  getDocuments,
  getJobMatches,
  listResumeTemplates,
  getResumeTemplate,
  tailorResumeAsync,
  getTailorResult,
  pollJobResult,
  approveGeneratedDocument,
  exportGeneratedDocument,
  getResumeRevisions,
  type DocumentView,
  type JobView,
  type MatchReportView,
  type ResumeTemplateView,
  type TailoredResumeResponse,
  type CanonicalResume,
  type ResumeRevisionView,
} from '../lib/api';
import { DiffViewer } from '../components/DiffViewer';
import { TemplateSelector } from '../components/TemplateSelector';
import { DocumentPreview, TemplatePreviewSideBySide } from '../components/TemplatePreview';
import { RevisionHistory } from '../components/RevisionHistory';
import { ResumeKeywordCoverage } from '../components/ResumeKeywordCoverage';
import { ExperienceEditor } from '../components/ExperienceEditor';
import { ResumeEditor } from '../components/ResumeEditor';
import { ResumeSectionSuggestions, type ResumeWordingTopic, type WordingUpdate } from '../components/ResumeSectionSuggestions';
import { ResumeAutoSuggestions } from '../components/ResumeAutoSuggestions';
import { ResumeSkillCategorization } from '../components/ResumeSkillCategorization';
import { ResumeKeywordGuide } from '../components/ResumeKeywordGuide';
import { annotateResumePreview } from '../components/resumePreviewAnnotations';
import { getResumeReviewSections, isWritingSection, type ResumeReviewSection } from '../components/resumeReviewSections';

interface TailorState {
  step: 'select' | 'preview' | 'approved' | 'polling';
  resumeId?: string;
  uploadedResume?: Pick<DocumentView, 'id' | 'originalFilename'>;
  matchReportId?: string;
  templateId?: string;
  tailoredResponse?: TailoredResumeResponse;
  draft?: CanonicalResume;
  acceptedChanges: Set<number>;
  rejectedChanges: Set<number>;
  generatedDocId?: string;
  instructions?: string;
  loading: boolean;
  error: string | null;
  // Template content for preview
  templateHtml?: string;
  templateCss?: string;
  // Original resume for comparison
  originalResume?: CanonicalResume;
  // Polling state
  pollingRunId?: string;
  pollingProgress?: string;
  // Revision history
  revisions?: ResumeRevisionView[];
  selectedRevision?: ResumeRevisionView;
  activeTab: 'changes' | 'preview' | 'revisions';
  reviewSection: ResumeReviewSection | null;
  // Stage details (from tailored response)
  stages?: TailoredResumeResponse['stages'];
}

// Remove only suggestions invalidated by a manual edit. A reordered bullet list
// invalidates its own positions, but other employers retain their comparisons.
function manualEdit(previous: CanonicalResume, draft: CanonicalResume, section: ResumeReviewSection): WordingUpdate {
  if (section !== 'experience' && section !== 'projects') return { draft, replaces: [section] };
  const replaces = previous[section].flatMap((entry, index) => {
    const updated = draft[section][index];
    const field = section + '[' + index + '].';
    if (!updated) return [field];
    const changed: string[] = [];
    if (entry.description !== updated.description) changed.push(field + 'description');
    if (entry.highlights !== updated.highlights) changed.push(field + 'highlights');
    return changed;
  });
  return { draft, replaces };
}

function applyReviewDecision(
  resume: CanonicalResume, change: TailoredResumeResponse['changes'][number], selected: CanonicalResume,
) {
  if (change.field === 'summary') {
    resume.basics.summary = selected.basics.summary;
  } else if (change.field === 'skills') {
    resume.skills = structuredClone(selected.skills);
  } else {
    const match = /^(experience|projects)\[(\d+)\]\.(?:description|highlights\[(\d+)\])$/.exec(change.field);
    if (!match) return;
    const section = match[1] === 'experience' ? 'experience' : 'projects';
    const index = Number(match[2]);
    const target = resume[section][index];
    const source = selected[section][index];
    if (!target || !source) return;
    if (match[3] === undefined) target.description = source.description ?? '';
    else target.highlights[Number(match[3])] = source.highlights[Number(match[3])] ?? '';
  }
}

export function ResumeTailorPage() {
  const { jobId } = useParams<{ jobId: string }>();
  return jobId ? <ResumeStudio key={jobId} jobId={jobId} /> : <p>No job ID provided</p>;
}

function ResumeStudio({ jobId }: { jobId: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [job, setJob] = useState<JobView | null>(null);
  const [pageSize, setPageSize] = useState<'Letter' | 'A4'>('Letter');
  const [wording, setWording] = useState<{ topic: ResumeWordingTopic; revision: number }>();
  const [highlight, setHighlight] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [ready, setReady] = useState(false);
  const [optionsVersion, refreshOptions] = useState(0);
  const [documents, setDocuments] = useState<DocumentView[]>([]);
  const [matchReports, setMatchReports] = useState<MatchReportView[]>([]);
  const [templates, setTemplates] = useState<ResumeTemplateView[]>([]);
  const [state, setState] = useState<TailorState>({
    step: 'select',
    acceptedChanges: new Set(),
    rejectedChanges: new Set(),
    loading: false,
    error: null,
    activeTab: 'changes',
    reviewSection: 'summary',
  });
  useTabReturn(() => {
    if (ready && state.step === 'select' && (!documents.length || !job?.description?.trim())) {
      refreshOptions(version => version + 1);
    }
  });
  const { reviewSection } = state;
  const reviewSections = getResumeReviewSections(state.draft);
  const writingSection = reviewSection !== 'experience' && isWritingSection(reviewSection) ? reviewSection : undefined;
  const sectionChanges = (state.tailoredResponse?.changes ?? []).flatMap((change, index) =>
    change.section === reviewSection ? [{ change, index }] : []);
  const openWording = (topic: ResumeWordingTopic) => {
    if (!writingSection) return;
    setWording(previous => ({ topic: { ...topic, section: writingSection }, revision: (previous?.revision ?? 0) + 1 }));
  };

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    const resumeId = searchParams.get('resume');
    const matchId = searchParams.get('match');
    Promise.all([getJob(jobId), getDocuments(), listResumeTemplates(), getJobMatches(jobId).catch(() => ({ matches: [] }))])
      .then(([posting, files, layouts, reports]) => {
        if (cancelled) return;
        const resumes = files.filter(d => d.documentType === 'resume' && d.textExtractionStatus === 'complete');
        const selected = resumes.find(d => d.id === resumeId) ?? (resumes.length === 1 ? resumes[0] : undefined);
        const matches = reports.matches.filter(m => m.status === 'complete');
        const template = layouts.find(t => t.isDefault && !t.isSystem) ?? layouts.find(t => t.isDefault) ?? layouts[0];
        setJob(posting);
        setDocuments(resumes);
        setTemplates(layouts);
        setMatchReports(matches);
        setState(previous => ({
          ...previous, resumeId: selected?.id, templateId: template?.id,
          matchReportId: matches.find(m => m.id === matchId && m.resumeId === selected?.id)?.id,
          error: template ? null : 'No resume templates available.',
        }));
      })
      .catch(() => {
        if (!cancelled) setState(previous => ({ ...previous, error: 'Could not load the job or resume options. Refresh to try again.' }));
      })
      .finally(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; };
  }, [jobId, searchParams, optionsVersion]);

  const reviewedResume = useMemo(() => {
    if (!state.draft) return undefined;
    const cleanLines = (lines: string[]) => lines.map(resumeText).filter(Boolean);
    const { basics, experience, projects, skills, education } = state.draft;
    return {
      ...state.draft,
      basics: { ...basics, email: basics.email?.trim() || undefined, summary: resumeSummary(basics.summary) || undefined },
      skills: uniqueResumeSkills(skills),
      experience: experience.map(role => ({
        ...resumeEntry(role), technologies: cleanLines(role.technologies),
      })),
      projects: projects.filter(project => resumeText(project.name)).map(project => ({
        ...resumeEntry(project), name: resumeText(project.name), technologies: cleanLines(project.technologies),
      })),
      education: normalizeResumeEducation(education),
    };
  }, [state.draft]);
  const corrections = useMemo(() => state.originalResume && reviewedResume
    ? reviewResumeFacts(state.originalResume, reviewedResume).corrections : [], [state.originalResume, reviewedResume]);
  const postingKeywords = useMemo(() => findJobKeywords(job?.description ?? '', job?.derivedSkills ?? []), [job]);
  const reviewKeywords = useMemo(() => [...new Set([
    ...postingKeywords, ...(state.stages?.keywordCoverage?.keywords.map(item => item.keyword) ?? []),
  ])], [postingKeywords, state.stages]);
  const originalHtml = useMemo(() => state.originalResume && state.templateHtml
    ? renderDocumentTemplate(state.templateHtml, state.templateCss ?? '', { ...state.originalResume }) : undefined,
  [state.originalResume, state.templateHtml, state.templateCss]);
  const renderedHtml = useMemo(() => {
    if (!reviewedResume || !state.templateHtml) return undefined;
    const html = renderDocumentTemplate(state.templateHtml, state.templateCss ?? '', { ...reviewedResume });
    return highlight && state.step === 'preview' && reviewSection
      ? annotateResumePreview(html, originalHtml, reviewKeywords, reviewSection)
      : html;
  }, [reviewedResume, state.templateHtml, state.templateCss, state.step, originalHtml, reviewKeywords, reviewSection, highlight]);

  const handleGenerate = async () => {
    if (!state.resumeId || !state.templateId) {
      setState(prev => ({ ...prev, error: 'Please select a resume and template' }));
      return;
    }
    const uploadedResume = documents.find(doc => doc.id === state.resumeId);
    setWording(undefined);
    setHighlight(false);

    setState(prev => ({ ...prev, loading: true, error: null, step: 'polling', pollingProgress: 'Starting…' }));

    try {
      const template = await getResumeTemplate(state.templateId);
      if (!template) throw new Error('The selected template is unavailable. Choose another template.');
      const { runId } = await tailorResumeAsync({
        baseResumeId: state.resumeId,
        jobId,
        templateId: state.templateId,
        matchReportId: state.matchReportId,
        instructions: state.instructions?.trim() || undefined,
      });
      setState(prev => ({ ...prev, pollingRunId: runId }));

      const result = await pollJobResult(getTailorResult, runId, {
        intervalMs: 3000,
        onProgress: status => setState(prev => ({
          ...prev,
          pollingProgress: status === 'pending' ? 'Job queued…' : 'Tailoring your resume…',
        })),
      });
      if (result.status === 'failed' || !result.result) {
        throw new Error(result.error || 'No result returned from tailoring');
      }
      const response = result.result;
      const revisions = response.resumeId
        ? (await getResumeRevisions(response.resumeId).catch(() => null))?.revisions
        : undefined;

      const originalResume = {
        ...response.originalCanonicalResume,
        education: normalizeResumeEducation(response.originalCanonicalResume.education),
      };
      // Always review the generated content, keeping the source untouched for comparison.
      const draft = structuredClone(response.canonicalResume);
      draft.education = normalizeResumeEducation(draft.education);
      draft.experience = draft.experience.map(entry => resumeEntry(entry, true));
      draft.projects = draft.projects.map(entry => resumeEntry(entry, true));
      draft.skills = uniqueResumeSkills(draft.skills);

      setState(prev => ({
        ...prev,
        step: 'preview',
        draft,
        tailoredResponse: response,
        generatedDocId: response.generatedDocumentId,
        templateHtml: template.htmlTemplate,
        templateCss: template.cssTemplate,
        loading: false,
        acceptedChanges: new Set(response.changes.map((_, index) => index)),
        rejectedChanges: new Set(),
        originalResume,
        uploadedResume: uploadedResume && { id: uploadedResume.id, originalFilename: uploadedResume.originalFilename },
        pollingRunId: undefined,
        pollingProgress: undefined,
        revisions,
        selectedRevision: undefined,
        stages: response.stages,
        activeTab: 'changes',
        reviewSection: 'summary',
      }));
    } catch (err) {
      setState(prev => ({
        ...prev,
        step: 'select',
        loading: false,
        pollingRunId: undefined,
        pollingProgress: undefined,
        error: err instanceof Error ? err.message : 'Failed to generate tailored resume',
      }));
    }
  };

  const decideChange = (index: number, accept: boolean) => {
    setState(previous => {
      if (!previous.draft || !previous.tailoredResponse || previous.loading) return previous;
      const draft = structuredClone(previous.draft);
      const acceptedChanges = new Set(previous.acceptedChanges);
      const rejectedChanges = new Set(previous.rejectedChanges);
      const selected = accept ? previous.tailoredResponse.canonicalResume : previous.tailoredResponse.originalCanonicalResume;
      applyReviewDecision(draft, previous.tailoredResponse.changes[index], selected);
      (accept ? acceptedChanges : rejectedChanges).add(index);
      (accept ? rejectedChanges : acceptedChanges).delete(index);
      return { ...previous, draft, acceptedChanges, rejectedChanges };
    });
  };

  const applyWordingUpdate = (update: (draft: CanonicalResume) => WordingUpdate) => {
    setState(previous => {
      if (!previous.draft || previous.loading) return previous;
      const { draft, replaces } = update(previous.draft);
      if (draft === previous.draft) return previous;
      if (!replaces?.length || !previous.tailoredResponse) return { ...previous, draft };
      const acceptedChanges = new Set<number>();
      const rejectedChanges = new Set<number>();
      const changes: TailoredResumeResponse['changes'] = [];
      previous.tailoredResponse.changes.forEach((change, oldIndex) => {
        if (replaces.some(prefix => change.field.startsWith(prefix))) return;
        if (previous.acceptedChanges.has(oldIndex)) acceptedChanges.add(changes.length);
        if (previous.rejectedChanges.has(oldIndex)) rejectedChanges.add(changes.length);
        changes.push(change);
      });
      return { ...previous, draft, acceptedChanges, rejectedChanges, tailoredResponse: { ...previous.tailoredResponse, changes } };
    });
  };

  const selectSection = (section: ResumeReviewSection | null) => {
    setWording(undefined);
    setState(previous => ({ ...previous, reviewSection: section, activeTab: 'changes' }));
  };

  const handleSelectRevision = (revision: ResumeRevisionView) => {
    setState(prev => ({
      ...prev,
      selectedRevision: revision,
      activeTab: 'preview', // Switch to preview tab to show comparison
    }));
  };

  const handleApprove = async () => {
    if (!state.tailoredResponse || !state.generatedDocId || !reviewedResume || state.loading || reviewSection !== null) return;

    setState(prev => ({ ...prev, loading: true, error: null }));

    try {
      const approved = await approveGeneratedDocument(state.generatedDocId, reviewedResume, corrections);
      const saved = 'basics' in approved.canonicalContent ? approved.canonicalContent : reviewedResume;
      setState(prev => ({
        ...prev,
        step: 'approved',
        generatedDocId: approved.id,
        draft: saved,
        revisions: prev.revisions?.map(revision => revision.id === prev.tailoredResponse?.resumeId
          ? { ...revision, canonicalResume: saved } : revision),
        loading: false,
        error: null,
      }));
    } catch (err) {
      setState(prev => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to approve document',
      }));
    }
  };

  const handleExport = async (format: 'pdf' | 'docx' | 'html') => {
    if (!state.generatedDocId || exporting) return;
    setExporting(true);
    setState(previous => ({ ...previous, error: null }));

    try {
      const { blob, fileName } = await exportGeneratedDocument(state.generatedDocId, {
        format,
        pageSize,
      });

      // Download the file
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setState(prev => ({
        ...prev,
        error: err instanceof Error ? err.message : 'Failed to export document',
      }));
    } finally {
      setExporting(false);
    }
  };

  const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900';
  const control = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-600 dark:bg-slate-900';
  const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-800';
  const primary = 'rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
  const muted = 'text-sm text-slate-600 dark:text-slate-300';
  const approved = state.step === 'approved';
  const reports = matchReports.filter(report => report.resumeId === state.resumeId);
  const selected = templates.find(t => t.id === state.templateId);
  const checks = [...(state.tailoredResponse?.warnings ?? [])];
  if (reviewedResume) {
    const { basics } = reviewedResume;
    if (!basics.email?.trim() && !basics.phone?.trim()) checks.push('Add an email or phone number under Contact details.');
    if (!basics.summary?.trim()) checks.push('Consider adding a short summary of your most relevant work.');
    if (state.draft?.projects.some(project => !project.name.trim() && (project.description.trim() || project.highlights.some(line => line.trim())))) {
      checks.push('A project has no name and will be omitted. Add a name in Projects to include it.');
    }
  }
  const comparison = state.templateHtml && state.originalResume && reviewedResume && <>
    {state.selectedRevision && <button className={button} onClick={() => setState(prev => ({ ...prev, selectedRevision: undefined }))}>Compare with original resume</button>}
    <TemplatePreviewSideBySide originalResume={state.selectedRevision?.canonicalResume ?? state.originalResume}
      uploadedResume={state.selectedRevision?.canonicalResume ? undefined : state.uploadedResume}
      tailoredResume={reviewedResume} htmlTemplate={state.templateHtml} cssTemplate={state.templateCss ?? ''}
      originalLabel={state.selectedRevision?.canonicalResume ? state.selectedRevision.name : 'Original resume'}
      tailoredLabel={approved ? 'Approved resume comparison' : 'Current draft'} />
    {state.tailoredResponse?.originalText && <details>
      <summary className="cursor-pointer">Text extracted from the uploaded resume</summary>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-sans text-sm">{state.tailoredResponse.originalText}</pre>
    </details>}
  </>;
  const history = !!state.revisions?.length && <RevisionHistory revisions={state.revisions} onSelectRevision={handleSelectRevision}
    currentRevisionId={state.tailoredResponse?.resumeId ?? ''} />;

  return (
    <div className="mx-auto max-w-7xl space-y-4 text-slate-900 dark:text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{approved ? 'Resume approved' : 'Tailor resume'}</h1>
          <p className={muted}>{[job?.title, job?.companyName].filter(Boolean).join(', ')}</p>
        </div>
        {state.step === 'select' && <button className={button} onClick={() => navigate(-1)}>Back</button>}
        {state.step === 'preview' && <div className="flex flex-wrap gap-2">
          <button className={button} disabled={state.loading} onClick={() => {
            if (window.confirm('Start over? Your unsaved draft edits will be lost.')) setState(prev => ({ ...prev, step: 'select', error: null }));
          }}>Start over</button>
          {reviewSection || state.activeTab !== 'changes'
            ? <button className={primary} onClick={() => selectSection(null)}>Review &amp; finish</button>
            : <button className={primary} disabled={state.loading} onClick={handleApprove}>
              {state.loading ? 'Saving…' : corrections.length ? 'Approve corrected resume' : 'Approve resume'}
            </button>}
        </div>}
      </header>
      {state.error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{state.error}</p>}
      {!ready && <p role="status">Loading resume options…</p>}
      {ready && state.step === 'select' && job && <>
        <div className="grid gap-4 lg:grid-cols-2">
          <section className={panel + ' space-y-4'}>
            <h2 className="text-lg font-semibold">Build your draft</h2>
            {documents.length ? <label className="grid gap-1.5 text-sm font-medium">Base resume
              <select className={control} value={state.resumeId ?? ''} onChange={event => {
                const resumeId = event.target.value;
                setState(prev => ({ ...prev, resumeId, matchReportId: undefined }));
              }}>
                <option disabled value="">Select an uploaded resume</option>
                {documents.map(doc => <option key={doc.id} value={doc.id}>{doc.originalFilename}</option>)}
              </select>
            </label> : <p>No processed resume yet. <Link to="/documents" className="underline">Upload a resume</Link></p>}
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Template</p>
              <TemplateSelector templates={templates} selectedId={state.templateId} onSelect={templateId => setState(prev => ({ ...prev, templateId }))} />
              {templates.length > 1 && <p className={muted}>{selected?.description}</p>}
            </div>
            <details>
              <summary className="cursor-pointer text-sm font-medium">Optional instructions{reports.length ? ' and match report' : ''}</summary>
              {!!reports.length && <select aria-label="Match report" className={control + ' mt-3'} value={state.matchReportId ?? ''}
                onChange={event => { const id = event.target.value; setState(prev => ({ ...prev, matchReportId: id || undefined })); }}>
                <option value="">No match report</option>
                {reports.map(r => <option key={r.id} value={r.id}>{r.matchScore}/100 · {new Date(r.generatedAt).toLocaleDateString()} · {r.provider}</option>)}
              </select>}
              <textarea aria-label="Additional instructions" rows={3} className={control + ' mt-3'} value={state.instructions ?? ''}
                placeholder="For example, emphasize my billing experience and keep the summary brief."
                onChange={event => { const instructions = event.target.value; setState(prev => ({ ...prev, instructions })); }} />
            </details>
            <button className={primary + ' w-full'} disabled={!state.resumeId || !state.templateId || !job.description?.trim()} onClick={handleGenerate}>Generate Tailored Resume</button>
            <p className={muted}>You can edit the draft before saving. Your original file stays unchanged.</p>
          </section>
          <section className={panel + ' space-y-3'}>
            <h2 className="text-lg font-semibold">Job description</h2>
            <div className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words pr-2 text-sm leading-6">
              {job.description?.trim() || <Link className="underline" to={`/jobs/${jobId}`}>Add a job description before generating your resume.</Link>}
            </div>
          </section>
        </div>
        <details className={panel}><summary className="cursor-pointer font-medium">Explore job keywords</summary>
          <ResumeKeywordGuide keywords={postingKeywords} education={job.derivedEducation} />
        </details>
      </>}
      {state.step === 'polling' && <section role="status" className={panel + ' py-16 text-center'}>
        <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-4 border-indigo-100 border-t-indigo-700" />
        <h2 className="font-semibold">{state.pollingProgress}</h2>
        <p className={muted}>You can switch tabs. Return to this job to review your draft.</p>
      </section>}
      {state.step === 'preview' && state.tailoredResponse && renderedHtml && <>
        <div className="flex flex-wrap items-center gap-2">
          {(['changes', 'preview', 'revisions'] as const).map(tab => tab === 'revisions' && !history ? null :
            <button key={tab} disabled={state.loading} aria-pressed={state.activeTab === tab}
              className={button + ' aria-pressed:border-indigo-500 aria-pressed:text-indigo-700 dark:aria-pressed:text-indigo-300'}
              onClick={() => setState(prev => ({ ...prev, activeTab: tab, reviewSection: tab === 'changes' ? prev.reviewSection ?? 'summary' : prev.reviewSection }))}>
              {{ changes: 'Edit', preview: 'Compare', revisions: 'History' }[tab]}
            </button>)}
          <details className="basis-full text-sm">
            <summary className="cursor-pointer">Job description</summary>
            <p className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-words">{job?.description}</p>
          </details>
        </div>
        {state.activeTab === 'preview' && <section className={panel + ' space-y-3'}>{comparison}</section>}
        {state.activeTab === 'revisions' && history}
        <div hidden={state.activeTab !== 'changes'} className="space-y-4">{reviewSection ? <>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <section aria-label={reviewSections.find(s => s.id === reviewSection)?.label} className={panel + ' space-y-4'}>
              <label className="grid gap-1 text-sm font-semibold">Edit section
                <select className={control} value={reviewSection} onChange={e => selectSection(e.target.value as ResumeReviewSection)}>
                  {reviewSections.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>
              {reviewSection === 'summary' && <p className={muted}>Lead with your role and one specific contribution. Aim for 2–3 sentences.</p>}
              <div key={reviewSection} className="space-y-3">
                {reviewSection === 'experience' && state.draft && state.generatedDocId && (
                  <ExperienceEditor resume={state.draft} documentId={state.generatedDocId} keywords={reviewKeywords}
                    jdText={job?.description} disabled={state.loading}
                    onChange={draft => applyWordingUpdate(previous => manualEdit(previous, draft, 'experience'))} />
                )}
                {state.draft && reviewSection && (writingSection || reviewSection === 'contact' || reviewSection === 'skills') && (
                  <div className="space-y-2">
                      {reviewSection === 'projects' && (
                        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Use context for scope or purpose. Put each distinct accomplishment in a bullet.</p>
                      )}
                      <ResumeEditor resume={state.draft} section={reviewSection} disabled={state.loading}
                        onPolish={targetId => openWording({ targetId })}
                        onChange={draft => applyWordingUpdate(previous => manualEdit(previous, draft, reviewSection))} />
                  </div>
                )}
                {reviewSection === 'skills' && state.draft && state.generatedDocId && (
                  <ResumeSkillCategorization draft={state.draft} documentId={state.generatedDocId}
                    disabled={state.loading} onApply={applyWordingUpdate} />
                )}
                {state.draft && state.generatedDocId && writingSection && <>
                  {wording && <ResumeSectionSuggestions key={wording.revision} draft={state.draft} source={state.originalResume}
                    documentId={state.generatedDocId} topic={wording.topic} jdText={job?.description} jobTerms={reviewKeywords} disabled={state.loading}
                    onApply={applyWordingUpdate} onClose={() => setWording(undefined)} />}
                  <ResumeAutoSuggestions draft={state.draft} section={writingSection} documentId={state.generatedDocId}
                    jdText={job?.description} jobTerms={reviewKeywords} disabled={state.loading} onApply={applyWordingUpdate} />
                </>}
                {reviewSection !== 'experience' && sectionChanges.length > 0 && (
                  <details className={panel}>
                    <summary className="cursor-pointer font-medium">Original and suggested wording ({sectionChanges.length})</summary>
                    <DiffViewer key={sectionChanges.length} changes={sectionChanges.map(item => item.change)}
                      onAcceptChange={index => decideChange(sectionChanges[index].index, true)}
                      onRejectChange={index => decideChange(sectionChanges[index].index, false)}
                      acceptedIndices={new Set(sectionChanges.flatMap(({ index }, at) => state.acceptedChanges.has(index) ? [at] : []))}
                      rejectedIndices={new Set(sectionChanges.flatMap(({ index }, at) => state.rejectedChanges.has(index) ? [at] : []))}
                      disabled={state.loading}
                      skillComparison={{ original: state.tailoredResponse.originalCanonicalResume.skills, proposed: state.tailoredResponse.canonicalResume.skills }} />
                  </details>
                )}
                {writingSection && <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                  <summary className="cursor-pointer font-medium">Job keywords</summary>
                  <div className="mt-3"><ResumeKeywordGuide keywords={reviewKeywords} education={job?.derivedEducation} source={state.originalResume}
                    draft={reviewedResume} section={writingSection} onWording={openWording} /></div>
                </details>}
                {(reviewSection === 'certifications' || reviewSection === 'awards' || reviewSection === 'languages') && (
                  <p className="text-sm text-slate-600 dark:text-slate-300">Check this section in the full preview.</p>
                )}
              </div>
            </section>
            <section className="min-w-0 space-y-2 lg:sticky lg:top-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Live preview</h2>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />Highlight edits and keywords
                </label>
              </div>
              <DocumentPreview title="Live resume preview" html={renderedHtml} height="h-[72dvh]" />
            </section>
          </div>
          {reviewSection !== 'experience' && state.stages?.keywordCoverage && <details className={panel}>
            <summary className="cursor-pointer font-medium">Check keyword coverage</summary>
            <ResumeKeywordCoverage report={state.stages.keywordCoverage} reviewedResume={reviewedResume} onDraftWording={writingSection ? openWording : undefined} />
          </details>}
        </> : <div className="mx-auto max-w-4xl space-y-3">
          <p className={muted}>Check the details below before approving. Choose Edit to change any section.</p>
          {!!corrections.length && <section className={panel}>
            <h2 className="font-semibold">Source details you corrected</h2>
            {corrections.map(change => <p className="break-words" key={change.field}>{change.field} · {change.before} → {change.after}</p>)}
          </section>}
          {!!checks.length && <section className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
            <h2 className="font-semibold">Items to check</h2>
            <ul className="list-disc pl-5">{checks.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </section>}
          <DocumentPreview title="Final resume preview" html={renderedHtml} />
        </div>}</div>
      </>}
      {approved && renderedHtml && <>
        <div className={panel + ' flex flex-wrap items-center gap-2'}>
          <select aria-label="Export page size" className={button + ' dark:bg-slate-900'} value={pageSize} onChange={event => setPageSize(event.target.value as 'Letter' | 'A4')}>
            <option>Letter</option><option>A4</option>
          </select>
          {(['pdf','docx','html'] as const).map(format => <button key={format} disabled={exporting}
            className={format === 'pdf' ? primary : button} onClick={() => handleExport(format)}>
            Download {format === 'docx' ? 'Word' : format.toUpperCase()}
          </button>)}
          {exporting && <span role="status">Preparing download…</span>}
          <Link className="text-sm font-semibold underline sm:ml-auto" to={`/applications/${jobId}?resume=${state.generatedDocId}`}>Continue to application</Link>
        </div>
        <div className="mx-auto max-w-4xl"><DocumentPreview title="Approved resume" html={renderedHtml} /></div>
        {history && <details className={panel}><summary className="cursor-pointer">Revision history</summary>{history}</details>}
        <details className={panel + ' space-y-3'} open={state.selectedRevision ? true : undefined}>
          <summary className="cursor-pointer">Compare with original or revision</summary>{comparison}
        </details>
        <div className="flex flex-wrap gap-3">
          <button className={button} onClick={() => setState(prev => ({ ...prev, step: 'select', error: null }))}>Tailor another resume</button>
          <Link className={button} to="/generated-documents">Saved documents</Link>
          <Link className={button} to="/jobs">Back to jobs</Link>
        </div>
      </>}
    </div>
  );
}
