import { useState, useEffect, useMemo, useRef } from 'react';
import { reviewResumeFacts, findJobKeywords, renderDocumentTemplate, resumeEntry, resumeSummary, resumeText, uniqueResumeSkills } from '@jobnavigator/shared';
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
import { StageDetails } from '../components/StageDetails';
import { ResumeEditor } from '../components/ResumeEditor';
import { ResumeSectionSuggestions, type ResumeWordingTopic } from '../components/ResumeSectionSuggestions';
import { ResumeKeywordGuide } from '../components/ResumeKeywordGuide';
import { annotateResumePreview } from '../components/resumePreviewAnnotations';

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
  // Stage details (from tailored response)
  stages?: TailoredResumeResponse['stages'];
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
  const navigate = useNavigate();
  const { jobId } = useParams<{ jobId: string }>();
  const [searchParams] = useSearchParams();
  const [job, setJob] = useState<JobView | null>(null);
  const [pageSize, setPageSize] = useState<'Letter' | 'A4'>('Letter');
  const [wording, setWording] = useState<{ topic: ResumeWordingTopic; revision: number }>();
  const [pane, setPane] = useState<'split' | 'edit' | 'preview'>('split');
  const editor = useRef<HTMLDetailsElement>(null);
  const editSkills = useRef(false);
  const [editRequest, setEditRequest] = useState(0);
  useEffect(() => {
    if (!editRequest || !editor.current) return;
    editor.current.open = true;
    const section = editSkills.current ? editor.current.querySelector<HTMLDetailsElement>('#resume-skills-editor') ?? editor.current : editor.current;
    section.open = true;
    section.scrollIntoView?.({ block: 'start' });
    section.querySelector('summary')?.focus({ preventScroll: true });
  }, [editRequest]);
  const openWording = (topic: ResumeWordingTopic) => {
    setPane(previous => previous === 'preview' ? 'split' : previous);
    setWording(previous => ({ topic, revision: (previous?.revision ?? 0) + 1 }));
  };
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
  });
  const openEditor = (skills = false) => {
    setPane(previous => previous === 'preview' ? 'edit' : previous);
    editSkills.current = skills;
    setState(previous => ({ ...previous, activeTab: 'changes' }));
    setEditRequest(request => request + 1);
  };

  // Load initial data
  useEffect(() => {
    if (!jobId) return;
    loadJob();
    loadDocuments();
    loadMatchReports();
    loadTemplates();
  }, [jobId]);



  // Auto-select resume and match report from query params
  useEffect(() => {
    if (!jobId) return;
    const resumeId = searchParams.get('resume');
    const matchReportId = searchParams.get('match');
    if (resumeId) {
      setState(prev => ({ ...prev, resumeId }));
    }
    if (matchReportId) {
      setState(prev => ({ ...prev, matchReportId }));
    }
  }, [jobId, searchParams]);

  const loadJob = async () => {
    try {
      const j = await getJob(jobId!);
      setJob(j);
    } catch (err) {
      console.error('Failed to load job:', err);
    }
  };

  const loadDocuments = async () => {
    try {
      const docs = await getDocuments();
      // Filter to resumes with extracted text
      const resumes = docs.filter(d => d.documentType === 'resume' && d.textExtractionStatus === 'complete');
      setDocuments(resumes);
    } catch (err) {
      console.error('Failed to load documents:', err);
    }
  };

  const loadMatchReports = async () => {
    try {
      const { matches } = await getJobMatches(jobId!);
      setMatchReports(matches.filter(m => m.status === 'complete'));
    } catch (err) {
      console.error('Failed to load match reports:', err);
    }
  };

  const loadTemplates = async () => {
    try {
      const tmpls = await listResumeTemplates();
      setTemplates(tmpls);
      // Auto-select default template
      const defaultTmpl = tmpls.find(t => t.isDefault && !t.isSystem) ?? tmpls.find(t => t.isDefault) ?? tmpls[0];
      if (defaultTmpl) {
        setState(prev => ({ ...prev, templateId: prev.templateId ?? defaultTmpl.id }));
      }
    } catch (err) {
      console.error('Failed to load templates:', err);
    }
  };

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
      education: education.filter(entry => resumeText(entry.institution) || resumeText(entry.degree)).map(entry => ({
        ...entry, institution: resumeText(entry.institution), degree: resumeText(entry.degree), highlights: cleanLines(entry.highlights),
      })),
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
    if (!reviewedResume || !state.templateHtml || state.step !== 'preview' || state.activeTab !== 'changes') return undefined;
    const html = renderDocumentTemplate(state.templateHtml, state.templateCss ?? '', { ...reviewedResume });
    return annotateResumePreview(html, originalHtml, reviewKeywords);
  }, [reviewedResume, state.templateHtml, state.templateCss, state.step, state.activeTab, originalHtml, reviewKeywords]);

  const handleGenerate = async () => {
    if (!state.resumeId || !state.templateId || !jobId) {
      setState(prev => ({ ...prev, error: 'Please select a resume and template' }));
      return;
    }
    const uploadedResume = documents.find(doc => doc.id === state.resumeId);
    setWording(undefined);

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

      const draft = structuredClone(response.originalCanonicalResume);


      setState(prev => ({
        ...prev,
        step: 'preview',
        draft,
        tailoredResponse: response,
        generatedDocId: response.generatedDocumentId,
        templateHtml: template.htmlTemplate,
        templateCss: template.cssTemplate,
        loading: false,
        acceptedChanges: new Set(),
        rejectedChanges: new Set(),
        originalResume: response.originalCanonicalResume,
        uploadedResume: uploadedResume && { id: uploadedResume.id, originalFilename: uploadedResume.originalFilename },
        pollingRunId: undefined,
        pollingProgress: undefined,
        revisions,
        selectedRevision: undefined,
        stages: response.stages,
        activeTab: 'changes',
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
      if (accept ? !acceptedChanges.has(index) : acceptedChanges.has(index)) {
        const selected = accept ? previous.tailoredResponse.canonicalResume : previous.tailoredResponse.originalCanonicalResume;
        applyReviewDecision(draft, previous.tailoredResponse.changes[index], selected);
      }
      (accept ? acceptedChanges : rejectedChanges).add(index);
      (accept ? rejectedChanges : acceptedChanges).delete(index);
      return { ...previous, draft, acceptedChanges, rejectedChanges };
    });
  };

  const handleSelectRevision = (revision: ResumeRevisionView) => {
    setState(prev => ({
      ...prev,
      selectedRevision: revision,
      activeTab: 'preview', // Switch to preview tab to show comparison
    }));
  };

  const handleApprove = async () => {
    if (!state.tailoredResponse || !state.generatedDocId || !reviewedResume || state.loading) return;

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
    if (!state.generatedDocId) return;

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
      URL.revokeObjectURL(url);
    } catch (err) {
      setState(prev => ({
        ...prev,
        error: err instanceof Error ? err.message : 'Failed to export document',
      }));
    }
  };

  const handleBack = () => {
    if (state.step === 'preview') {
      setState(prev => ({ ...prev, step: 'select', tailoredResponse: undefined }));
    } else if (state.step === 'approved') {
      setState(prev => ({ ...prev, step: 'select', tailoredResponse: undefined }));
    } else {
      navigate(-1);
    }
  };

  if (!jobId) {
    return (
      <div className="p-6 text-center text-gray-500">
        No job ID provided
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto p-3 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 mb-2 inline-flex items-center gap-1"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back to Jobs
          </button>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Tailor Resume</h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            Create a job-specific version of your resume for <strong>{job?.title || 'this position'}</strong>
          </p>
        </div>
        {state.step === 'approved' && state.generatedDocId && (
          <div className="flex gap-2">
            <select aria-label="Export page size" value={pageSize} onChange={event => setPageSize(event.target.value as 'Letter' | 'A4')}
              className="rounded-lg border px-2 py-1 text-sm dark:bg-slate-900">
              <option value="Letter">US Letter</option>
              <option value="A4">A4</option>
            </select>
            <button
              type="button"
              onClick={() => handleExport('pdf')}
              className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg"
            >
              Export PDF
            </button>
            <button
              type="button"
              onClick={() => handleExport('docx')}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              Export DOCX
            </button>
            <button
              type="button"
              onClick={() => handleExport('html')}
              className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg"
            >
              Export HTML
            </button>
          </div>
        )}
      </div>

      {/* Error Banner */}
      {state.error && (
        <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{state.error}</span>
          <button
            type="button"
            onClick={() => setState(prev => ({ ...prev, error: null }))}
            className="text-red-500 hover:text-red-700"
          >
            ×
          </button>
        </div>
      )}

      {/* Polling Step */}
      {state.step === 'polling' && (
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-8 text-center">
          <div className="max-w-md mx-auto">
            <div className="w-16 h-16 mx-auto mb-6 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
            <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">Tailoring Your Resume</h2>
            <p className="text-gray-500 dark:text-gray-400 mb-6">{state.pollingProgress || 'Processing...'}</p>
            <div className="text-sm text-gray-400 dark:text-gray-500">
              This may take 60-120 seconds with Ollama. You can navigate away and check back later.
            </div>
            {state.pollingRunId && (
              <div className="mt-4 text-xs text-gray-500 dark:text-gray-400 font-mono">
                Run ID: {state.pollingRunId}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Step 1: Select Resume, Match Report, Template */}
      {state.step === 'select' && job && <ResumeKeywordGuide keywords={postingKeywords} education={job.derivedEducation} />}
      {state.step === 'select' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Resume Selection */}
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Select Base Resume</h2>
              {documents.length === 0 ? (
                <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                  <svg className="mx-auto h-12 w-12 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  </svg>
                  <p className="mt-2">No resumes uploaded yet</p>
                  <p className="text-sm">Upload a resume on the Documents page first</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {documents.map(doc => (
                    <label
                      key={doc.id}
                      className={`flex items-center p-4 rounded-lg border-2 cursor-pointer transition-colors ${
                        state.resumeId === doc.id
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                          : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600'
                      }`}
                    >
                      <input
                        type="radio"
                        name="resume"
                        value={doc.id}
                        checked={state.resumeId === doc.id}
                        onChange={() => setState(prev => ({ ...prev, resumeId: doc.id, matchReportId: undefined }))}
                        className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300"
                      />
                      <div className="ml-4 flex-1 min-w-0">
                        <div className="font-medium text-gray-900 dark:text-white truncate">{doc.originalFilename}</div>
                        <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2">
                          <span>{(doc.size / 1024).toFixed(1)} KB</span>
                          <span className="px-2 py-0.5 text-xs bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 rounded">
                            Text Extracted
                          </span>
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Match Report Selection */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Match Report (Optional)</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">
                Using a match report helps the AI emphasize matched skills and address gaps.
              </p>
              <label className="flex items-center p-4 rounded-lg border-2 cursor-pointer transition-colors border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600">
                <input
                  type="radio"
                  name="matchReport"
                  value=""
                  checked={!state.matchReportId}
                  onChange={() => setState(prev => ({ ...prev, matchReportId: undefined }))}
                  className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300"
                />
                <div className="ml-4">
                  <div className="font-medium text-gray-900 dark:text-white">No match report (use job description only)</div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">AI will analyze the job description directly</div>
                </div>
              </label>
              {matchReports.filter(report => report.resumeId === state.resumeId).map(report => (
                <label
                  key={report.id}
                  className={`flex items-center p-4 rounded-lg border-2 cursor-pointer transition-colors ${
                    state.matchReportId === report.id
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                      : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="matchReport"
                    value={report.id}
                    checked={state.matchReportId === report.id}
                    onChange={() => setState(prev => ({ ...prev, matchReportId: report.id }))}
                    className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300"
                  />
                  <div className="ml-4 flex-1 min-w-0">
                    <div className="font-medium text-gray-900 dark:text-white">Match Report — Score: {report.matchScore}/100</div>
                    <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2">
                      <span>Generated {new Date(report.generatedAt).toLocaleDateString()}</span>
                      <span className="px-2 py-0.5 text-xs bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300 rounded">
                        {report.provider}
                      </span>
                    </div>
                    <div className="text-sm text-gray-500 dark:text-gray-400 mt-1">{report.matchReport.fitSummary as string}</div>
                  </div>
                </label>
              ))}
            </div>

            {/* Instructions */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Additional Instructions (Optional)</h2>
              <textarea
                value={state.instructions || ''}
                onChange={e => setState(prev => ({ ...prev, instructions: e.target.value }))}
                maxLength={4000}
                placeholder="e.g., Emphasize my leadership experience, keep it to 1 page, highlight cloud skills..."
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
                Guide the AI on how to tailor your resume. Be specific about what to emphasize or de-emphasize.
              </p>
            </div>
          </div>

          {/* Template Selection */}
          <div className="space-y-6">
            <TemplateSelector
              templates={templates}
              selectedId={state.templateId}
              onSelect={id => setState(prev => ({ ...prev, templateId: id }))}
            />

            {/* Generate Button */}
            <button
              type="button"
              onClick={handleGenerate}
              disabled={state.loading || !state.resumeId || !state.templateId}
              className="w-full py-3 px-4 text-lg font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
            >
              {state.loading ? 'Generating…' : 'Generate Tailored Resume'}
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Preview Changes (Tabbed Interface) */}
      {state.step === 'preview' && state.tailoredResponse && (
        <div className="space-y-6">
          {/* Header with tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Review your draft</h2>
              <p className="text-gray-500 dark:text-gray-400">
                Edit your resume, review AI wording, then approve the version you want to export.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button type="button" disabled={state.loading} onClick={() => openEditor()}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold dark:border-slate-600">
                Edit draft
              </button>
              <button
                type="button"
                onClick={handleBack}
                disabled={state.loading}
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg"
              >
                Back
              </button>
              <button
                type="button"
                onClick={handleApprove}
                disabled={state.loading}
                className="px-4 py-2 text-sm font-medium text-white bg-green-600 hover:bg-green-700 disabled:opacity-50 rounded-lg"
              >
                {state.loading ? 'Approving…' : corrections.length ? 'Approve corrected resume' : 'Approve resume'}
              </button>
            </div>
          </div>

          {corrections.length > 0 && <section className="rounded-lg border p-3 text-sm dark:border-slate-700">
            <h3 className="font-semibold">Source details you corrected</h3>
            <ul>{corrections.map(change => <li key={change.field}>{change.field.split('.').at(-1)} · {change.before} → {change.after}</li>)}</ul>
          </section>}

          {/* Warnings */}
          {state.tailoredResponse.warnings.length > 0 && (
            <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
              <h3 className="font-medium text-yellow-800 dark:text-yellow-200 mb-2 flex items-center gap-2">
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                Warnings
              </h3>
              <ul className="text-sm text-yellow-700 dark:text-yellow-300 space-y-1">
                {state.tailoredResponse.warnings.map((w, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span>•</span>
                    <span>{w}{w.startsWith('Some proposed edits were left out') && ' You can still make changes with Edit draft.'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Tab Navigation */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-clip">
            <nav className="flex border-b border-gray-200 dark:border-gray-700 overflow-x-auto" aria-label="Resume review tabs">
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'changes' }))}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  state.activeTab === 'changes'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                Changes
              </button>
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'preview' }))}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  state.activeTab === 'preview'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                Compare resumes
              </button>
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'revisions' }))}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  state.activeTab === 'revisions'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                Revisions
              </button>
            </nav>

            {/* Tab Panels */}
            <div className="p-3 sm:p-5">
              {/* Changes Tab */}
              {state.activeTab === 'changes' && (
                <div className="space-y-6">
                  <div role="group" aria-label="Resume workspace layout" className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
                    {([{ id: 'split', label: 'Editor + preview' }, { id: 'edit', label: 'Editor only' }, { id: 'preview', label: 'Preview only' }] as const).map(mode => (
                      <button key={mode.id} type="button" aria-pressed={pane === mode.id} onClick={() => setPane(mode.id)}
                        className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 aria-pressed:bg-white aria-pressed:text-indigo-700 aria-pressed:shadow-sm dark:text-slate-300 dark:aria-pressed:bg-slate-700 dark:aria-pressed:text-white">
                        {mode.label}
                      </button>
                    ))}
                  </div>
                  <div className={`grid items-start gap-5 ${pane === 'split' ? 'lg:grid-cols-2' : ''}`}>
                    <section hidden={pane === 'preview'} className="min-w-0 space-y-4">
                      {state.draft && state.generatedDocId && (
                        wording ? <ResumeSectionSuggestions key={wording.revision} draft={state.draft} source={state.originalResume} documentId={state.generatedDocId}
                          topic={wording.topic} jdText={job?.description} disabled={state.loading}
                          onApply={update => setState(previous => {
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
                          })}
                          onClose={() => setWording(undefined)} />
                          : <div className="flex flex-wrap gap-2">
                            <button type="button" disabled={state.loading || !(state.draft.basics.summary?.trim() ||
                              [...state.draft.experience, ...state.draft.projects].some(entry => entry.description?.trim() || entry.highlights.some(line => line.trim())) ||
                              state.draft.education.some(entry => entry.highlights.some(line => line.trim())))}
                              onClick={() => openWording({ targetId: 'draft:all' })}
                              className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                              Rewrite current draft
                            </button>
                            <button type="button" disabled={state.loading} onClick={() => openWording({})}
                              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold dark:border-slate-600">
                              Rewrite one section
                            </button>
                          </div>
                      )}
                      {state.draft && (
                        <div className="space-y-2">
                          <label htmlFor="resume-summary" className="block font-semibold">Professional summary</label>
                          <textarea id="resume-summary" rows={4} value={state.draft.basics.summary ?? ''} disabled={state.loading}
                            className="block w-full rounded-lg border border-gray-300 bg-transparent px-3 py-2 text-sm dark:border-gray-600"
                            onChange={event => {
                              const summary = event.target.value;
                              setState(previous => previous.draft
                                ? { ...previous, draft: { ...previous.draft, basics: { ...previous.draft.basics, summary } } }
                                : previous);
                            }} />
                          <button type="button" disabled={state.loading} onClick={() => openWording({ targetId: 'summary' })}
                            className="text-sm font-semibold text-indigo-700 underline dark:text-indigo-300">Humanize summary</button>
                          {!reviewedResume?.basics.summary && (
                            <p className="text-sm text-gray-600 dark:text-gray-300">
                              {state.tailoredResponse.changes.some(change => change.field === 'summary')
                                ? 'Accept the summary suggestion below or write your own to show it at the top of the resume.'
                                : 'Write a summary to show it at the top of the resume.'}
                            </p>
                          )}
                        </div>
                      )}
                      {state.draft && (
                        <details open ref={editor} className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
                          <summary className="cursor-pointer font-medium">Edit resume{!reviewedResume?.projects.length && ' · Add a project'}</summary>
                          <div className="mt-4">
                            <ResumeEditor resume={state.draft} original={state.originalResume} disabled={state.loading}
                              onPolish={targetId => openWording({ targetId })}
                              onChange={draft => setState(previous => ({ ...previous, draft }))} />
                          </div>
                        </details>
                      )}
                      <details className="rounded-lg border p-3 dark:border-slate-700"><summary className="cursor-pointer font-medium">Job keywords</summary>
                      <ResumeKeywordGuide keywords={reviewKeywords} education={job?.derivedEducation} source={state.originalResume}
                        draft={reviewedResume} onWording={openWording} onSkills={() => openEditor(true)} />
                      </details>
                      <h3 className="font-semibold">Proposed changes</h3>
                      <DiffViewer
                        key={state.tailoredResponse.changes.length}
                        changes={state.tailoredResponse.changes}
                        onAcceptChange={index => decideChange(index, true)}
                        onRejectChange={index => decideChange(index, false)}
                        acceptedIndices={state.acceptedChanges}
                        rejectedIndices={state.rejectedChanges}
                        disabled={state.loading}
                        skillComparison={{ original: state.tailoredResponse.originalCanonicalResume.skills, proposed: state.tailoredResponse.canonicalResume.skills }}
                      />
                    </section>
                    {renderedHtml && <section hidden={pane === 'edit'} className="min-w-0 lg:sticky lg:top-4">
                      <h3 className="mb-2 font-semibold">Live resume preview</h3>
                      <p className="mb-2 flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
                        <span className="rounded bg-yellow-200 px-1 text-slate-900">Job keyword</span>
                        <span className="font-semibold text-blue-700 dark:text-blue-300">Edited wording</span>
                      </p>
                      <DocumentPreview html={renderedHtml} title="Live resume preview" />
                    </section>}
                  </div>
                  {pane !== 'preview' && state.stages && <StageDetails stages={state.stages} reviewedResume={reviewedResume} onDraftWording={openWording} />}
                </div>
              )}

              {/* Preview Tab */}
              {state.activeTab === 'preview' && state.templateHtml && state.originalResume && reviewedResume && (
                <div className="space-y-6">
                  {/* Live Template Preview */}
                  <div>
                    <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Live Template Preview</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                      Compare the original with the draft that will be saved when you approve it.
                    </p>
                    {state.selectedRevision && (
                      <button type="button" className="mb-3 text-sm text-blue-600 dark:text-blue-300"
                        onClick={() => setState(prev => ({ ...prev, selectedRevision: undefined }))}>
                        Compare with original resume
                      </button>
                    )}
                    {state.tailoredResponse.originalText && <details className="mb-4 rounded-lg border p-3 dark:border-slate-700">
                      <summary className="cursor-pointer font-medium">Text extracted from the uploaded resume</summary>
                      <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words font-sans text-sm">{state.tailoredResponse.originalText}</pre>
                    </details>}
                    <TemplatePreviewSideBySide
                      originalResume={state.selectedRevision?.canonicalResume ?? state.originalResume}
                      uploadedResume={state.selectedRevision?.canonicalResume ? undefined : state.uploadedResume}
                      tailoredResume={reviewedResume}
                      htmlTemplate={state.templateHtml}
                      cssTemplate={state.templateCss ?? ''}
                      originalLabel={state.selectedRevision?.canonicalResume ? state.selectedRevision.name : 'Original Resume'}
                      tailoredLabel="Reviewed draft"
                    />
                  </div>
                </div>
              )}

              {/* Revisions Tab */}
              {state.activeTab === 'revisions' && (
                <div>
                  <RevisionHistory
                    revisions={state.revisions || []}
                    onSelectRevision={handleSelectRevision}
                    currentRevisionId={state.tailoredResponse.resumeId ?? ''}
                  />

                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {/* Step 3: Approved */}
      {state.step === 'approved' && state.generatedDocId && state.tailoredResponse && state.originalResume && state.templateHtml && reviewedResume && (
        <div className="space-y-6">
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-xl p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-green-600 dark:text-green-400" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                </svg>
              </div>
              <div>
                <h2 className="text-xl font-bold text-green-800 dark:text-green-200">Resume Approved!</h2>
                <p className="text-green-700 dark:text-green-300 mt-1">
                  Your tailored resume has been approved and saved. You can now export it as PDF, DOCX, or HTML.
                </p>
                <Link to={`/applications/${jobId}?resume=${state.generatedDocId}`}
                  className="mt-3 inline-flex rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800">
                  Continue to application
                </Link>
              </div>
            </div>
          </div>

          {/* Revision History (if available) */}
          {(state.revisions && state.revisions.length > 0) && (
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
              <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Revision History</h3>
              <RevisionHistory
                revisions={state.revisions}
                onSelectRevision={handleSelectRevision}
                currentRevisionId={state.tailoredResponse.resumeId ?? ''}
              />
            </div>
          )}

          {/* Side-by-side Template Preview */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Template Preview Comparison</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              Compare the saved resume with your original or a previous revision.
            </p>
            {state.selectedRevision && (
              <button type="button" className="mb-3 text-sm text-blue-600 dark:text-blue-300"
                onClick={() => setState(prev => ({ ...prev, selectedRevision: undefined }))}>
                Compare with original resume
              </button>
            )}
            <TemplatePreviewSideBySide
              originalResume={state.selectedRevision?.canonicalResume ?? state.originalResume}
              uploadedResume={state.selectedRevision?.canonicalResume ? undefined : state.uploadedResume}
              tailoredResume={reviewedResume}
              htmlTemplate={state.templateHtml}
              cssTemplate={state.templateCss ?? ''}
              originalLabel={state.selectedRevision?.canonicalResume ? state.selectedRevision.name : 'Original Resume'}
              tailoredLabel="Approved resume"
            />
          </div>

          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Export Options</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <button
                type="button"
                onClick={() => handleExport('pdf')}
                className="p-6 text-center border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-red-500 dark:hover:border-red-500 transition-colors"
              >
                <div className="w-12 h-12 mx-auto mb-3 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center">
                  <svg className="w-6 h-6 text-red-600 dark:text-red-400" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M10 2a6 6 0 00-6 6v3.586l-.707.707A1 1 0 004 14h12a1 1 0 00.707-1.707L16 11.586V8a6 6 0 00-6-6zm0 12a4 4 0 004-4V8a4 4 0 10-8 0v3.586l-.707.707A1 1 0 004 14h12a1 1 0 00.707-1.707L16 11.586V8a4 4 0 004 4z" />
                  </svg>
                </div>
                <div className="font-medium text-gray-900 dark:text-white">PDF</div>
                <div className="text-sm text-gray-500 dark:text-gray-400">Best for applications</div>
              </button>

              <button
                type="button"
                onClick={() => handleExport('docx')}
                className="p-6 text-center border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-blue-500 dark:hover:border-blue-500 transition-colors"
              >
                <div className="w-12 h-12 mx-auto mb-3 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center">
                  <svg className="w-6 h-6 text-blue-600 dark:text-blue-400" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M4 4a2 2 0 00-2 2v1h16V6a2 2 0 00-2-2H4z" />
                    <path fillRule="evenodd" d="M18 9H2v5a2 2 0 002 2h12a2 2 0 002-2V9zM4 13a1 1 0 011-1h1a1 1 0 110 2H5a1 1 0 01-1-1zm5-1a1 1 0 100 2h1a1 1 0 100-2H9z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="font-medium text-gray-900 dark:text-white">DOCX</div>
                <div className="text-sm text-gray-500 dark:text-gray-400">Editable in Word</div>
              </button>

              <button
                type="button"
                onClick={() => handleExport('html')}
                className="p-6 text-center border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-gray-500 dark:hover:border-gray-500 transition-colors"
              >
                <div className="w-12 h-12 mx-auto mb-3 bg-gray-100 dark:bg-gray-700 rounded-full flex items-center justify-center">
                  <svg className="w-6 h-6 text-gray-600 dark:text-gray-400" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M10.707 2.293a1 1 0 00-1.414 0l-7 7a1 1 0 000 1.414l7 7a1 1 0 001.414-1.414L4.414 10l6.293-6.293a1 1 0 000-1.414z" />
                    <path d="M9.293 2.293a1 1 0 011.414 0l7 7a1 1 0 010 1.414l-7 7a1 1 0 01-1.414-1.414L15.586 10l-6.293-6.293a1 1 0 010-1.414z" />
                  </svg>
                </div>
                <div className="font-medium text-gray-900 dark:text-white">HTML</div>
                <div className="text-sm text-gray-500 dark:text-gray-400">For web or further editing</div>
              </button>
            </div>
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={handleBack}
              className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg"
            >
              Tailor Another Resume
            </button>
            <button
              type="button"
              onClick={() => navigate('/generated-documents')}
              className="px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg"
            >
              View All Tailored Resumes
            </button>
            <button
              type="button"
              onClick={() => navigate('/jobs')}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              Back to Jobs
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
