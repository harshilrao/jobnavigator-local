import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  getJob,
  getDocuments,
  getJobMatches,
  listResumeTemplates,
  getResumeTemplate,
  tailorResume,
  tailorResumeAsync,
  getTailorResult,
  pollJobResult,
  checkTailorStatus,
  approveGeneratedDocument,
  exportGeneratedDocument,
  getResumeRevisions,
  type DocumentView,
  type JobView,
  type MatchReportView,
  type ResumeTemplateView,
  type ResumeTemplateDetail,
  type TailoredResumeResponse,
  type CanonicalResume,
  type TailorResumeAsyncInput,
  type ResumeRevisionView,
} from '../lib/api';
import { DiffViewer } from '../components/DiffViewer';
import { TemplateSelector } from '../components/TemplateSelector';
import { TemplatePreviewSideBySide } from '../components/TemplatePreview';
import { RevisionHistory } from '../components/RevisionHistory';
import { StageDetails } from '../components/StageDetails';

interface TailorState {
  step: 'select' | 'preview' | 'approved' | 'polling';
  resumeId?: string;
  matchReportId?: string;
  templateId?: string;
  tailoredResponse?: TailoredResumeResponse;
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
  activeTab: 'changes' | 'preview' | 'revisions' | 'html';
  // Stage details (from tailored response)
  stages?: TailoredResumeResponse['stages'];
}

export function ResumeTailorPage() {
  const navigate = useNavigate();
  const { jobId } = useParams<{ jobId: string }>();
  const [searchParams] = useSearchParams();
  const [job, setJob] = useState<JobView | null>(null);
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
      const defaultTmpl = tmpls.find(t => t.isDefault);
      if (defaultTmpl) {
        setState(prev => ({ ...prev, templateId: defaultTmpl.id }));
      }
    } catch (err) {
      console.error('Failed to load templates:', err);
    }
  };

  // Fetch template content when templateId changes
  useEffect(() => {
    if (!state.templateId) return;
    const fetchTemplate = async () => {
      try {
        const template = await getResumeTemplate(state.templateId!);
        if (template) {
          setState(prev => ({ ...prev, templateHtml: template.htmlTemplate, templateCss: template.cssTemplate }));
        }
      } catch (err) {
        console.error('Failed to load template content:', err);
      }
    };
    fetchTemplate();
  }, [state.templateId]);

  const handleGenerate = async () => {
    console.log('[ResumeTailor] handleGenerate called', { resumeId: state.resumeId, templateId: state.templateId, matchReportId: state.matchReportId, jobId });
    if (!state.resumeId || !state.templateId) {
      console.log('[ResumeTailor] Missing resumeId or templateId');
      setState(prev => ({ ...prev, error: 'Please select a resume and template' }));
      return;
    }

    const startTime = Date.now();
    setState(prev => ({ ...prev, loading: true, error: null, step: 'polling', pollingProgress: 'Starting...' }));

    try {
      // First check if there's already a job in-flight for this scope
      console.log('[ResumeTailor] Checking for existing tailoring job...');
      const status = await checkTailorStatus(state.resumeId, jobId!);
      if (status.inFlight) {
        console.log('[ResumeTailor] Job already in-flight for this scope');
        setState(prev => ({ ...prev, error: 'A tailoring job is already in progress for this resume and job. Please wait or check status.' }));
        return;
      }

      // Launch async tailoring job
      console.log('[ResumeTailor] Launching async tailorResume...');
      const asyncInput: TailorResumeAsyncInput = {
        baseResumeId: state.resumeId,
        jobId: jobId!,
      };
      const asyncResponse = await tailorResumeAsync(asyncInput);
      const { runId, deduplicated } = asyncResponse;
      console.log('[ResumeTailor] Async job launched:', { runId, deduplicated });

      if (deduplicated) {
        setState(prev => ({ ...prev, error: 'A tailoring job is already in progress for this resume and job.' }));
        return;
      }

      // Update state to show polling
      setState(prev => ({ ...prev, pollingRunId: runId, pollingProgress: 'Job started, waiting for AI...' }));

      // Poll for result
      console.log('[ResumeTailor] Polling for result...');
      const result = await pollJobResult<TailoredResumeResponse>(
        getTailorResult,
        runId,
        {
          intervalMs: 3000,
          timeoutMs: 600000, // 10 minutes (Ollama multi-stage pipeline can take longer)
          onProgress: (status) => {
            console.log('[ResumeTailor] Poll status:', status);
            const progressMessages: Record<string, string> = {
              pending: 'Job queued...',
              running: 'AI is tailoring your resume...',
              completed: 'Tailoring complete!',
              failed: 'Tailoring failed',
            };
            setState(prev => ({ ...prev, pollingProgress: progressMessages[status] || status }));
          },
        }
      );

      console.log('[ResumeTailor] Poll result:', result);

      if (result.status === 'failed') {
        throw new Error(result.error || 'Tailoring failed');
      }

      if (!result.result) {
        throw new Error('No result returned from tailoring job');
      }

      const response = result.result;

      // Use the originalCanonicalResume from the response for comparison
      const originalResume = response.originalCanonicalResume;

      // Fetch revision history if we have a generated document ID
      // Note: This uses the generatedDocumentId as the resumeId for the revisions API
      // The backend will walk the Resume.parentId chain (if Resume documents exist)
      let revisions: ResumeRevisionView[] = [];
      if (response.generatedDocumentId) {
        try {
          const revResult = await getResumeRevisions(response.generatedDocumentId);
          revisions = revResult.revisions || [];
        } catch (revErr) {
          console.warn('[ResumeTailor] Failed to fetch revisions:', revErr);
          revisions = [];
        }
      }

      console.log('[ResumeTailor] handleGenerate: About to set state', {
        step: 'preview',
        hasTailoredResponse: !!response,
        generatedDocId: response.generatedDocumentId,
        hasOriginalResume: !!originalResume,
        revisionsCount: revisions.length,
        hasStages: !!(response as any).stages,
        activeTab: 'preview',
      });

      setState(prev => ({
        ...prev,
        step: 'preview',
        tailoredResponse: response,
        generatedDocId: response.generatedDocumentId,
        loading: false,
        acceptedChanges: new Set(),
        rejectedChanges: new Set(),
        originalResume,
        pollingRunId: undefined,
        pollingProgress: undefined,
        revisions,
        stages: (response as any).stages,
        // Default to 'preview' tab so users see the actual resume immediately
        activeTab: 'preview',
      }));
      const totalDuration = Date.now() - startTime;
      console.log('[ResumeTailor] Total handleGenerate completed in', totalDuration, 'ms');
      console.log('[ResumeTailor] State updated to preview step, activeTab should be preview');
    } catch (err) {
      const totalDuration = Date.now() - startTime;
      console.error('[ResumeTailor] Error after', totalDuration, 'ms:', err);
      setState(prev => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to generate tailored resume',
      }));
    }
  };

  const handleAcceptChange = (index: number) => {
    setState(prev => {
      const nextAccepted = new Set(prev.acceptedChanges);
      const nextRejected = new Set(prev.rejectedChanges);
      nextAccepted.add(index);
      nextRejected.delete(index);
      return { ...prev, acceptedChanges: nextAccepted, rejectedChanges: nextRejected };
    });
  };

  const handleRejectChange = (index: number) => {
    setState(prev => {
      const nextAccepted = new Set(prev.acceptedChanges);
      const nextRejected = new Set(prev.rejectedChanges);
      nextRejected.add(index);
      nextAccepted.delete(index);
      return { ...prev, acceptedChanges: nextAccepted, rejectedChanges: nextRejected };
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
    if (!state.tailoredResponse || !state.generatedDocId) return;

    setState(prev => ({ ...prev, loading: true, error: null }));

    try {
      // The tailorResume endpoint already saves the document as a draft with generatedDocumentId
      // We just need to approve it using that ID
      const approved = await approveGeneratedDocument(state.generatedDocId);
      setState(prev => ({
        ...prev,
        step: 'approved',
        generatedDocId: approved.id,
        loading: false,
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
        margins: { top: 20, right: 20, bottom: 20, left: 20 },
        pageSize: 'A4',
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
      setState(prev => ({ ...prev, step: 'preview' }));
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
    <div className="max-w-6xl mx-auto p-6 space-y-6">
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
                        onChange={() => setState(prev => ({ ...prev, resumeId: doc.id }))}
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
              {matchReports.map(report => (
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
              type="resume"
              selectedId={state.templateId}
              onSelect={id => setState(prev => ({ ...prev, templateId: id }))}
              onCreateNew={() => {}}
            />

            {/* Generate Button */}
            <button
              type="button"
              onClick={handleGenerate}
              disabled={state.loading || !state.resumeId || !state.templateId}
              className="w-full py-3 px-4 text-lg font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
            >
              {state.loading ? 'Generating... (Ollama may take 60-120s, check console)' : 'Generate Tailored Resume'}
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Preview Changes (Tabbed Interface) */}
      {(() => { console.log('[ResumeTailor] Render check:', { step: state.step, hasResponse: !!state.tailoredResponse, activeTab: state.activeTab, hasTemplateHtml: !!state.templateHtml, hasTemplateCss: !!state.templateCss, hasOriginalResume: !!state.originalResume }); return null; })()}
      {state.step === 'preview' && state.tailoredResponse && (
        <div className="space-y-6">
          {/* Header with tabs */}
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Review Changes</h2>
              <p className="text-gray-500 dark:text-gray-400">
                Accept or reject each proposed change. Changes marked as "New" are additions not in your original resume.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleBack}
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
                {state.loading ? 'Approving...' : 'Approve & Continue'}
              </button>
            </div>
          </div>

          {/* Summary Stats */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
              <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">
                {state.tailoredResponse.changes.length}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400">Total Changes</div>
            </div>
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
              <div className="text-2xl font-bold text-green-600 dark:text-green-400">
                {state.acceptedChanges.size}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400">Accepted</div>
            </div>
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
              <div className="text-2xl font-bold text-red-600 dark:text-red-400">
                {state.rejectedChanges.size}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400">Rejected</div>
            </div>
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
              <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">
                {state.tailoredResponse.changes.filter(c => c.isNew).length}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400">New Additions</div>
            </div>
          </div>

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
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Tab Navigation */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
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
                Preview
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
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'html' }))}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  state.activeTab === 'html'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
                HTML
              </button>
            </nav>

            {/* Tab Panels */}
            <div className="p-6">
              {/* Changes Tab */}
              {state.activeTab === 'changes' && (
                <div className="space-y-6">
                  {/* Diff Viewer */}
                  <DiffViewer
                    changes={state.tailoredResponse.changes}
                    onAcceptChange={handleAcceptChange}
                    onRejectChange={handleRejectChange}
                    acceptedIndices={state.acceptedChanges}
                    rejectedIndices={state.rejectedChanges}
                  />
                </div>
              )}

              {/* Preview Tab */}
              {state.activeTab === 'preview' && state.templateHtml && state.templateCss && state.originalResume && (
                <div className="space-y-6">
                  {/* Stage Details (if available) */}
                  {state.stages && (
                    <div className="mb-6">
                      <StageDetails stages={state.stages} />
                    </div>
                  )}

                  {/* Live Template Preview */}
                  <div>
                    <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Live Template Preview</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                      This shows how your resume will look with the selected template. Accepted changes are applied, rejected changes are not.
                    </p>
                    <TemplatePreviewSideBySide
                      originalResume={state.originalResume}
                      tailoredResume={state.tailoredResponse.canonicalResume}
                      htmlTemplate={state.templateHtml}
                      cssTemplate={state.templateCss}
                      originalLabel="Original Resume"
                      tailoredLabel="Tailored Resume (with accepted changes)"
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
                    currentRevisionId={state.tailoredResponse.generatedDocumentId}
                  />
                  {state.selectedRevision && (
                    <div className="mt-6 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
                      <h3 className="font-medium text-blue-900 dark:text-blue-100 mb-3">Comparing with Revision</h3>
                      <p className="text-sm text-blue-700 dark:text-blue-300">
                        Selected: <strong>{state.selectedRevision.name}</strong> ({new Date(state.selectedRevision.createdAt).toLocaleDateString()})
                        {state.selectedRevision.jobTitle && <span className="ml-2"> - {state.selectedRevision.jobTitle}</span>}
                      </p>
                      <p className="text-sm text-blue-700 dark:text-blue-300 mt-2">
                        Click "View This Revision" on a revision entry to load it for comparison.
                        This feature will load the full canonical resume from that revision for side-by-side diffing.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* HTML Preview Tab */}
              {state.activeTab === 'html' && (
                <div className="bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 max-h-96 overflow-auto p-4">
                  <div
                    className="prose dark:prose-invert max-w-none"
                    dangerouslySetInnerHTML={{ __html: state.tailoredResponse.htmlPreview }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Step 3: Approved */}
      {state.step === 'approved' && state.generatedDocId && state.tailoredResponse && state.originalResume && state.templateHtml && state.templateCss && (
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
                currentRevisionId={state.tailoredResponse.generatedDocumentId}
              />
            </div>
          )}

          {/* Side-by-side Template Preview */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Template Preview Comparison</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              Left: Your original resume &nbsp;|&nbsp; Right: Tailored resume (with accepted changes applied)
            </p>
            <TemplatePreviewSideBySide
              originalResume={state.originalResume}
              tailoredResume={state.tailoredResponse.canonicalResume}
              htmlTemplate={state.templateHtml}
              cssTemplate={state.templateCss}
              originalLabel="Original Resume"
              tailoredLabel="Tailored Resume"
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
              Back to Changes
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