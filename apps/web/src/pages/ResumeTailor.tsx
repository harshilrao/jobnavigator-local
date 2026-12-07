import { useState, useEffect, useMemo } from 'react';
import { reviewResumeFacts, findJobKeywords, normalizeResumeEducation, renderDocumentTemplate, resumeEntry, resumeSummary, resumeText, uniqueResumeSkills } from '@jobnavigator/shared';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  getJob,
  getDocuments,
  getJobMatches,
  listResumeTemplates,
  getResumeTemplate,
  getCurrentUser,
  tailorResumeAsync,
  getTailorResult,
  ApiResponseError,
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
import { ResumeEditor } from '../components/ResumeEditor';
import { ResumeSectionSuggestions, type ResumeWordingTopic, type WordingUpdate } from '../components/ResumeSectionSuggestions';
import { ResumeAutoSuggestions } from '../components/ResumeAutoSuggestions';
import { ResumeSkillCategorization } from '../components/ResumeSkillCategorization';
import { ResumeKeywordGuide } from '../components/ResumeKeywordGuide';
import { annotateResumePreview } from '../components/resumePreviewAnnotations';
import { ResumeReviewOverlay } from '../components/ResumeReviewOverlay';
import { getResumeReviewSections, isWritingSection, type ResumeReviewSection } from '../components/resumeReviewSections';
import { rememberTailorJob } from '../lib/tailorWorkspace';

interface TailorState {
  step: 'select' | 'preview' | 'approved' | 'polling';
  resumeId?: string;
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
  pollingProgress?: string;
  // Revision history
  revisions?: ResumeRevisionView[];
  selectedRevision?: ResumeRevisionView;
  activeTab: 'changes' | 'preview' | 'revisions';
  reviewSection: ResumeReviewSection | null;
  finalizedSections: Set<ResumeReviewSection>;
  // Stage details (from tailored response)
  stages?: TailoredResumeResponse['stages'];
}

interface TailorRun {
  runId: string;
  resumeId: string;
  templateId: string;
}

type WordingPanel = { topic: ResumeWordingTopic; revision: number };
type TailorSnapshot = {
  state: Omit<TailorState, 'acceptedChanges' | 'rejectedChanges' | 'finalizedSections'> & {
    acceptedChanges: number[];
    rejectedChanges: number[];
    finalizedSections: ResumeReviewSection[];
  };
  pageSize: 'Letter' | 'A4';
  wording?: WordingPanel;
  showFullResume: boolean;
};

const TAILOR_RUN_EVENT = 'jn:tailor-run';
const startingTailorRuns = new Set<string>();

function readTailorSnapshot(key: string): TailorSnapshot | null {
  try {
    const snapshot = JSON.parse(sessionStorage.getItem(key) ?? 'null') as TailorSnapshot | null;
    return snapshot?.state && Array.isArray(snapshot.state.acceptedChanges)
      && Array.isArray(snapshot.state.rejectedChanges) && Array.isArray(snapshot.state.finalizedSections)
      ? snapshot : null;
  } catch {
    return null;
  }
}

function readTailorRun(key: string): TailorRun | null {
  try {
    const run = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    return run && typeof run.runId === 'string' && typeof run.resumeId === 'string' && typeof run.templateId === 'string' ? run : null;
  } catch {
    return null;
  }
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
  const userId = getCurrentUser()?.id ?? '';
  return jobId ? <ResumeTailorWorkspace key={`${userId}:${jobId}`} jobId={jobId} userId={userId} /> : (
    <div className="p-6 text-center text-gray-500">No job ID provided</div>
  );
}

function ResumeTailorWorkspace({ jobId, userId }: { jobId: string; userId: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const runKey = `jn_tailor_run:${userId}:${jobId}`;
  const snapshotKey = `jn_tailor_view:${userId}:${jobId}`;
  const [run, setRun] = useState(() => readTailorRun(runKey));
  const isStarting = startingTailorRuns.has(runKey);
  const [snapshot] = useState(() => readTailorSnapshot(snapshotKey));
  const [job, setJob] = useState<JobView | null>(null);
  const [pageSize, setPageSize] = useState<'Letter' | 'A4'>(snapshot?.pageSize ?? 'Letter');
  const [wording, setWording] = useState<WordingPanel | undefined>(snapshot?.wording);
  const [showFullResume, setShowFullResume] = useState(snapshot?.showFullResume ?? false);
  const [documents, setDocuments] = useState<DocumentView[]>([]);
  const [matchReports, setMatchReports] = useState<MatchReportView[]>([]);
  const [templates, setTemplates] = useState<ResumeTemplateView[]>([]);
  const [state, setState] = useState<TailorState>(() => {
    const previous = snapshot?.state;
    const step = previous?.step === 'preview' || previous?.step === 'approved' ? previous.step
      : run || isStarting ? 'polling' : 'select';
    return {
      error: null, activeTab: 'changes', reviewSection: 'contact',
      ...previous,
      step,
      loading: step === 'polling',
      acceptedChanges: new Set(previous?.acceptedChanges),
      rejectedChanges: new Set(previous?.rejectedChanges),
      finalizedSections: new Set(previous?.finalizedSections),
    };
  });
  const runToPoll = state.step === 'polling' ? run : null;
  const { reviewSection, finalizedSections } = state;
  const uploadedResume = documents.find(doc => doc.id === state.resumeId);
  const reviewSections = getResumeReviewSections(state.draft);
  const writingSection = isWritingSection(reviewSection) ? reviewSection : undefined;
  const sectionChanges = (state.tailoredResponse?.changes ?? []).flatMap((change, index) =>
    change.section === reviewSection ? [{ change, index }] : []);
  const openWording = (topic: ResumeWordingTopic) => {
    if (!writingSection) return;
    setShowFullResume(false);
    setWording(previous => ({ topic: { ...topic, section: writingSection }, revision: (previous?.revision ?? 0) + 1 }));
  };

  // Load initial data
  useEffect(() => {
    rememberTailorJob(userId, jobId);
  }, [userId, jobId]);

  useEffect(() => {
    const saved: TailorSnapshot = {
      state: {
        ...state, loading: false, pollingProgress: undefined,
        acceptedChanges: [...state.acceptedChanges],
        rejectedChanges: [...state.rejectedChanges],
        finalizedSections: [...state.finalizedSections],
      },
      pageSize, wording, showFullResume,
    };
    try {
      sessionStorage.setItem(snapshotKey, JSON.stringify(saved));
    } catch {
      // Keep the current editor usable if the browser cannot store a snapshot.
    }
  }, [snapshotKey, state, pageSize, wording, showFullResume]);

  useEffect(() => {
    loadJob();
    loadDocuments();
    loadMatchReports();
    loadTemplates();
  }, [jobId]);
  // Auto-select resume and match report from query params
  useEffect(() => {
    const resumeId = searchParams.get('resume');
    const matchReportId = searchParams.get('match');
    setState(prev => prev.step === 'select' ? {
      ...prev, resumeId: prev.resumeId ?? resumeId ?? undefined, matchReportId: prev.matchReportId ?? matchReportId ?? undefined,
    } : prev);
  }, [jobId, searchParams]);

  useEffect(() => {
    const onRun = (event: Event) => {
      const { key, run, error } = (event as CustomEvent<{ key: string; run?: TailorRun; error?: string }>).detail;
      if (key !== runKey) return;
      if (run) setRun(run);
      else setState(prev => ({ ...prev, step: 'select', loading: false, error: error ?? null }));
    };
    window.addEventListener(TAILOR_RUN_EVENT, onRun);
    const saved = readTailorRun(runKey);
    if (saved) setRun(current => current?.runId === saved.runId ? current : saved);
    return () => window.removeEventListener(TAILOR_RUN_EVENT, onRun);
  }, [runKey]);

  const loadJob = async () => {
    try {
      const j = await getJob(jobId);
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
      const { matches } = await getJobMatches(jobId);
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
    if (!reviewedResume || !state.templateHtml || state.step !== 'preview' || state.activeTab !== 'changes') return undefined;
    const html = renderDocumentTemplate(state.templateHtml, state.templateCss ?? '', { ...reviewedResume });
    return annotateResumePreview(html, originalHtml, reviewKeywords, showFullResume ? undefined : reviewSection ?? undefined);
  }, [reviewedResume, state.templateHtml, state.templateCss, state.step, state.activeTab, originalHtml, reviewKeywords, reviewSection, showFullResume]);

  const clearRun = () => {
    if (readTailorRun(runKey)?.runId === run?.runId) sessionStorage.removeItem(runKey);
    setRun(null);
  };

  const handleGenerate = async () => {
    if (startingTailorRuns.has(runKey)) return;
    const { resumeId, templateId, matchReportId, instructions } = state;
    if (!resumeId || !templateId) {
      setState(prev => ({ ...prev, error: 'Please select a resume and template' }));
      return;
    }
    setWording(undefined);
    setShowFullResume(false);
    startingTailorRuns.add(runKey);
    setState(prev => ({ ...prev, loading: true, error: null, step: 'polling', pollingProgress: 'Starting…' }));

    try {
      const { runId } = await tailorResumeAsync({
        baseResumeId: resumeId, jobId, templateId, matchReportId, instructions: instructions?.trim() || undefined,
      });
      const nextRun = { runId, resumeId, templateId };
      sessionStorage.setItem(runKey, JSON.stringify(nextRun));
      window.dispatchEvent(new CustomEvent(TAILOR_RUN_EVENT, { detail: { key: runKey, run: nextRun } }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start resume tailoring';
      window.dispatchEvent(new CustomEvent(TAILOR_RUN_EVENT, { detail: { key: runKey, error: message } }));
    } finally {
      startingTailorRuns.delete(runKey);
    }
  };

  useEffect(() => {
    const run = runToPoll;
    if (!run) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let finished = false;
    setState(prev => ({ ...prev, resumeId: run.resumeId, templateId: run.templateId, step: 'polling', loading: true, error: null }));

    const check = async () => {
      if (checking || finished || signal.aborted) return;
      clearTimeout(timer);
      checking = true;
      try {
        const result = await getTailorResult(run.runId, signal);
        if (signal.aborted) return;
        if (result.status === 'pending' || result.status === 'running') {
          setState(prev => ({ ...prev, pollingProgress: result.status === 'pending' ? 'Job queued…' : 'Tailoring your resume…' }));
          return;
        }
        if (result.status === 'failed' || !result.result) throw new Error(result.error || 'No result returned from tailoring');

        const response = result.result;
        const [template, history] = await Promise.all([
          getResumeTemplate(run.templateId).catch(error => {
            if (error instanceof ApiResponseError && error.status === 404) return null;
            throw error;
          }),
          response.resumeId ? getResumeRevisions(response.resumeId).catch(() => null) : null,
        ]);
        if (signal.aborted) return;
        if (!template) throw new Error('The selected template is unavailable. Choose another template.');

        const originalResume = {
          ...response.originalCanonicalResume,
          education: normalizeResumeEducation(response.originalCanonicalResume.education),
        };
        const draft = structuredClone(originalResume);
        draft.experience = draft.experience.map(entry => resumeEntry(entry, true));
        draft.projects = draft.projects.map(entry => resumeEntry(entry, true));
        draft.skills = uniqueResumeSkills(draft.skills);

        finished = true;
        setState(prev => ({
          ...prev,
          step: 'preview', draft, originalResume, tailoredResponse: response, generatedDocId: response.generatedDocumentId,
          templateHtml: template.htmlTemplate, templateCss: template.cssTemplate, loading: false,
          acceptedChanges: new Set(), rejectedChanges: new Set(), pollingProgress: undefined,
          revisions: history?.revisions, selectedRevision: undefined, stages: response.stages,
          activeTab: 'changes', reviewSection: 'contact', finalizedSections: new Set(),
        }));
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof TypeError || (error instanceof ApiResponseError && error.status >= 500)) {
          setState(prev => ({ ...prev, pollingProgress: 'Connection lost. Reconnecting…' }));
          return;
        }
        finished = true;
        if (readTailorRun(runKey)?.runId === run.runId) sessionStorage.removeItem(runKey);
        setRun(null);
        setState(prev => ({
          ...prev, step: 'select', loading: false, pollingProgress: undefined,
          error: error instanceof ApiResponseError && error.status === 404
            ? 'This tailoring run is no longer available. Start a new run or check Tailored documents for a saved draft.'
            : error instanceof Error ? error.message : 'Failed to load the tailored resume',
        }));
      } finally {
        checking = false;
        if (!finished && !signal.aborted) timer = setTimeout(check, 3000);
      }
    };
    const refresh = () => { if (!document.hidden) void check(); };
    void check();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('online', refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [runToPoll, runKey]);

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

  const finalizeReviewSection = () => {
    setWording(undefined);
    setState(previous => {
      if (previous.loading || !previous.reviewSection) return previous;
      const finalized = new Set(previous.finalizedSections).add(previous.reviewSection);
      const rejectedChanges = new Set(previous.rejectedChanges);
      previous.tailoredResponse?.changes.forEach((change, index) => {
        if (change.section === previous.reviewSection && !previous.acceptedChanges.has(index)) rejectedChanges.add(index);
      });
      const next = getResumeReviewSections(previous.draft).find(section => !finalized.has(section.id));
      return { ...previous, reviewSection: next?.id ?? null, finalizedSections: finalized, rejectedChanges };
    });
  };

  const reopenReviewSection = (section: ResumeReviewSection) => {
    setWording(undefined);
    setShowFullResume(false);
    setState(previous => {
      if (previous.loading || !previous.finalizedSections.has(section)) return previous;
      const finalized = new Set(previous.finalizedSections);
      finalized.delete(section);
      return { ...previous, reviewSection: section, finalizedSections: finalized };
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
    if (!state.tailoredResponse || !state.generatedDocId || !reviewedResume || state.loading || reviewSection !== null) return;

    setState(prev => ({ ...prev, loading: true, error: null }));

    try {
      const approved = await approveGeneratedDocument(state.generatedDocId, reviewedResume, corrections);
      clearRun();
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
      clearRun();
      setState(prev => ({ ...prev, step: 'select', tailoredResponse: undefined }));
    } else if (state.step === 'approved') {
      setState(prev => ({ ...prev, step: 'select', tailoredResponse: undefined }));
    } else {
      navigate('/jobs');
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            to="/jobs"
            className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 mb-2 inline-flex items-center gap-1"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back to Jobs
          </Link>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Tailor Resume</h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            Create a job-specific version of your resume for <strong>{[job?.title, job?.companyName].filter(Boolean).join(', ') || 'this position'}</strong>
          </p>
        </div>
        {state.step === 'approved' && state.generatedDocId && (
          <div className="flex flex-wrap gap-2">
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
            {run && (
              <div className="mt-4 text-xs text-gray-500 dark:text-gray-400 font-mono">
                Run ID: {run.runId}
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
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">{reviewSection ? 'Review your resume' : 'Your resume is ready to approve'}</h2>
              <p className="text-gray-500 dark:text-gray-400">
                {reviewSection ? 'Review the wording on your resume and finalize each section to continue.' : 'Check the full resume before saving it for export.'}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleBack}
                disabled={state.loading}
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg"
              >
                Back to setup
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
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Tab Navigation */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-clip">
            <nav className="grid grid-cols-3 border-b border-gray-200 dark:border-gray-700 sm:flex sm:overflow-x-auto [&_svg]:hidden sm:[&_svg]:block" aria-label="Resume review tabs">
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'changes' }))}
                aria-pressed={state.activeTab === 'changes'}
                className={`flex min-h-11 items-center justify-center gap-2 border-b-2 px-2 py-2 text-xs font-medium transition-colors sm:whitespace-nowrap sm:px-4 sm:py-3 sm:text-sm ${
                  state.activeTab === 'changes'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                Section review
              </button>
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'preview' }))}
                aria-pressed={state.activeTab === 'preview'}
                className={`flex min-h-11 items-center justify-center gap-2 border-b-2 px-2 py-2 text-xs font-medium transition-colors sm:whitespace-nowrap sm:px-4 sm:py-3 sm:text-sm ${
                  state.activeTab === 'preview'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                Compare resumes
              </button>
              <button
                type="button"
                onClick={() => setState(prev => ({ ...prev, activeTab: 'revisions' }))}
                aria-pressed={state.activeTab === 'revisions'}
                className={`flex min-h-11 items-center justify-center gap-2 border-b-2 px-2 py-2 text-xs font-medium transition-colors sm:whitespace-nowrap sm:px-4 sm:py-3 sm:text-sm ${
                  state.activeTab === 'revisions'
                    ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-900/20'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                Revisions
              </button>
            </nav>

            {/* Tab Panels */}
            <div className="p-3 sm:p-5">
              {state.activeTab === 'changes' && renderedHtml && (
                <div className="space-y-6">
                  <ResumeReviewOverlay html={renderedHtml} sections={reviewSections} current={reviewSection} finalized={finalizedSections}
                    showFullResume={showFullResume} disabled={state.loading} onShowFullResume={() => setShowFullResume(previous => !previous)}
                    onFinalize={finalizeReviewSection} onReopen={reopenReviewSection}>
                    {reviewSection === 'skills' && state.draft && state.generatedDocId && (
                      <ResumeSkillCategorization draft={state.draft} documentId={state.generatedDocId}
                        disabled={state.loading} onApply={applyWordingUpdate} />
                    )}
                    {state.draft && state.generatedDocId && writingSection && <>
                      {wording && <ResumeSectionSuggestions key={wording.revision} draft={state.draft} source={state.originalResume}
                        documentId={state.generatedDocId} topic={wording.topic} jdText={job?.description} disabled={state.loading}
                        onApply={applyWordingUpdate} onClose={() => setWording(undefined)} />}
                      <ResumeAutoSuggestions draft={state.draft} section={writingSection} documentId={state.generatedDocId}
                        jdText={job?.description} disabled={state.loading} onApply={applyWordingUpdate} />
                    </>}
                    {sectionChanges.length > 0 && (
                      <section className="space-y-2" aria-label="Proposed changes for this section">
                        <h4 className="font-semibold">Proposed changes</h4>
                        <DiffViewer key={sectionChanges.length} changes={sectionChanges.map(item => item.change)}
                          onAcceptChange={index => decideChange(sectionChanges[index].index, true)}
                          onRejectChange={index => decideChange(sectionChanges[index].index, false)}
                          acceptedIndices={new Set(sectionChanges.flatMap(({ index }, at) => state.acceptedChanges.has(index) ? [at] : []))}
                          rejectedIndices={new Set(sectionChanges.flatMap(({ index }, at) => state.rejectedChanges.has(index) ? [at] : []))}
                          disabled={state.loading}
                          skillComparison={{ original: state.tailoredResponse.originalCanonicalResume.skills, proposed: state.tailoredResponse.canonicalResume.skills }} />
                      </section>
                    )}
                    {state.draft && reviewSection && (writingSection || reviewSection === 'contact' || reviewSection === 'skills') && (
                      <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                        <summary className="cursor-pointer font-medium">Edit section</summary>
                        <div className="mt-3">
                          {(reviewSection === 'experience' || reviewSection === 'projects') && (
                            <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Use context for scope or purpose. Put each distinct accomplishment in a bullet.</p>
                          )}
                          <ResumeEditor resume={state.draft} section={reviewSection} disabled={state.loading}
                            onPolish={targetId => openWording({ targetId })}
                            onChange={draft => setState(previous => previous.loading ? previous : { ...previous, draft })} />
                        </div>
                      </details>
                    )}
                    {writingSection && <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                      <summary className="cursor-pointer font-medium">Job keywords</summary>
                      <div className="mt-3"><ResumeKeywordGuide keywords={reviewKeywords} education={job?.derivedEducation} source={state.originalResume}
                        draft={reviewedResume} section={writingSection} onWording={openWording} /></div>
                    </details>}
                    {(reviewSection === 'certifications' || reviewSection === 'awards' || reviewSection === 'languages') && (
                      <p className="text-sm text-slate-600 dark:text-slate-300">Check this section on the resume above.</p>
                    )}
                  </ResumeReviewOverlay>
                  {reviewSection === null && (
                    <div className="mx-auto flex max-w-4xl justify-end">
                      <button type="button" onClick={handleApprove} disabled={state.loading}
                        className="rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
                        {state.loading ? 'Approving…' : corrections.length ? 'Approve corrected resume' : 'Approve resume'}
                      </button>
                    </div>
                  )}
                  {state.stages?.keywordCoverage && (
                    <ResumeKeywordCoverage report={state.stages.keywordCoverage} reviewedResume={reviewedResume}
                      onDraftWording={writingSection ? openWording : undefined} />
                  )}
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
                      uploadedResume={state.selectedRevision?.canonicalResume ? undefined : uploadedResume}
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

          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <h3 className="font-semibold text-gray-900 dark:text-white mb-4">Approved resume</h3>
            <DocumentPreview html={renderDocumentTemplate(state.templateHtml, state.templateCss ?? '', { ...reviewedResume })} title="Approved resume" />
          </div>
          <details open={state.selectedRevision ? true : undefined} className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
            <summary className="cursor-pointer font-semibold text-gray-900 dark:text-white mb-4">Compare with original or revision</summary>
            {state.selectedRevision && (
              <button type="button" className="mb-3 text-sm text-blue-600 dark:text-blue-300"
                onClick={() => setState(prev => ({ ...prev, selectedRevision: undefined }))}>
                Compare with original resume
              </button>
            )}
            <TemplatePreviewSideBySide
              originalResume={state.selectedRevision?.canonicalResume ?? state.originalResume}
              uploadedResume={state.selectedRevision?.canonicalResume ? undefined : uploadedResume}
              tailoredResume={reviewedResume}
              htmlTemplate={state.templateHtml}
              cssTemplate={state.templateCss ?? ''}
              originalLabel={state.selectedRevision?.canonicalResume ? state.selectedRevision.name : 'Original Resume'}
              tailoredLabel="Approved resume comparison"
            />
          </details>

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
