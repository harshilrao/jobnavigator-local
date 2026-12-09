import type { ResumeFactCorrection } from '@jobnavigator/shared';
import type { JobFilter, JobKeywordCoverage, SourceCapabilityStatus } from '@jobnavigator/shared';

export type { JobFilter, SourceCapabilityStatus } from '@jobnavigator/shared';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

type SessionUser = { id: string; email: string };
type Session = { accessToken: string; user: SessionUser };

let authToken: string | null = null;
let currentUser: SessionUser | null = null;
let sessionVersion = 0;
let refreshInFlight: Promise<string | null> | undefined;
let authQueue = Promise.resolve();
const sessionListeners = new Set<() => void>();

function loadStoredSession(): void {
  if (typeof localStorage === 'undefined') return;
  const token = localStorage.getItem('jn_token');
  const user = localStorage.getItem('jn_user');
  if (!token || !user) return;
  try {
    currentUser = JSON.parse(user);
    if (currentUser) authToken = token;
  } catch {
    // A corrupt stored profile will be replaced at sign-in.
  }
}
loadStoredSession();

function saveSession(session: Session | null) {
  authToken = session?.accessToken ?? null;
  const user = session?.user ?? null;
  const changed = currentUser?.id !== user?.id || currentUser?.email !== user?.email;
  if (typeof localStorage !== 'undefined') {
    if (session) {
      localStorage.setItem('jn_token', session.accessToken);
      if (changed) localStorage.setItem('jn_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('jn_token');
      localStorage.removeItem('jn_user');
    }
  }
  if (changed) {
    currentUser = user;
    sessionListeners.forEach(listener => listener());
  }
}

export function setSession(session: Session | null): void {
  sessionVersion++;
  saveSession(session);
}

export function getAuthToken(): string | null {
  return authToken;
}

export function getCurrentUser(): SessionUser | null {
  return currentUser;
}

export function subscribeToSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

// Refresh tokens rotate on the API. The lock also serializes auth calls across tabs
// in browsers that support Web Locks.
function withAuthLock<T>(operation: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return navigator.locks.request('jobnavigator-auth', operation);
  const result = authQueue.then(operation);
  authQueue = result.then(() => undefined, () => undefined);
  return result;
}

function refreshSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  const version = sessionVersion;
  const userId = currentUser?.id;
  refreshInFlight = withAuthLock(async () => {
    if (version !== sessionVersion) return null;
    const response = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    if (version !== sessionVersion) return null;
    if (!response.ok) {
      if ([400, 401, 403].includes(response.status)) setSession(null);
      return null;
    }

    const session: Session = await response.json();
    if (version !== sessionVersion) return null;
    if (session.user.id !== userId) {
      setSession(null);
      return null;
    }
    saveSession(session);
    return session.accessToken;
  }).catch(() => null).finally(() => { refreshInFlight = undefined; });
  return refreshInFlight;
}

async function fetchWithSession(path: string, init?: RequestInit, token?: string | null): Promise<Response> {
  const originalToken = token ?? authToken;
  const version = sessionVersion;
  const send = (bearer: string | null) => {
    const headers = new Headers(init?.headers);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    return fetch(`${API_BASE}${path}`, { ...init, headers });
  };

  const response = await send(originalToken);
  if (response.status !== 401 || !originalToken || init?.signal?.aborted || version !== sessionVersion) return response;

  // Another request may already have renewed the access token by the time this 401 arrives.
  const replacement = originalToken === authToken ? await refreshSession() : authToken;
  if (!replacement || version !== sessionVersion || init?.signal?.aborted) return response;

  const retry = await send(replacement);
  if (retry.status === 401 && version === sessionVersion && replacement === authToken) setSession(null);
  return retry;
}

export class ApiResponseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function requireOk(response: Response): Promise<void> {
  if (response.ok) return;
  const text = await response.text().catch(() => '');
  throw new ApiResponseError(response.status, `API ${response.status} ${response.statusText}${text ? ': ' + text : ''}`);
}

async function fetchJson<T>(path: string, init?: RequestInit, token?: string | null): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetchWithSession(path, { ...init, headers }, token);
  await requireOk(response);
  return response.json() as Promise<T>;
}

// ----- Jobs -----

export interface JobLocation {
  city?: string;
  region?: string;
  country?: string;
  remoteType: 'remote' | 'hybrid' | 'onsite' | 'unspecified';
}

export interface JobSalary {
  min?: number;
  max?: number;
  currency?: string;
  period?: 'hour' | 'month' | 'year';
}

export interface JobSourceLink {
  source: string;
  url: string;
  sourceJobId?: string;
  retrievedAt: string;
}

export interface JobProvenance {
  source: string;
  sourceJobId?: string;
  canonicalUrl?: string;
  originalUrl?: string;
  retrievedAt: string;
  retrievalMethod: 'manual' | 'csv' | 'json' | 'url-fetch' | 'scrape';
}

export interface JobView {
  id: string;
  ownerId: string;
  companyId?: string;
  companyName?: string;
  title: string;
  normalizedTitle?: string;
  description?: string;
  descriptionStatus:
    | 'complete'
    | 'partial'
    | 'missing'
    | 'blocked'
    | 'closed';
  descriptionRetryAt?: string;
  location: JobLocation;
  salary?: JobSalary;
  remoteType: 'remote' | 'hybrid' | 'onsite' | 'unspecified';
  seniority?: 'intern' | 'entry' | 'mid' | 'senior' | 'lead' | 'unspecified';
  employmentType?:
    | 'full-time'
    | 'part-time'
    | 'contract'
    | 'temporary'
    | 'freelance'
    | 'unspecified';
  departments: string[];
  sources: JobSourceLink[];
  provenance: JobProvenance;
  qualityStatus: 'good' | 'limited' | 'unsupported';
  isClosed: boolean;
  savedState: 'saved' | 'ignored' | 'viewed' | 'none';
  aiScore?: number;

  // Phase 6A: JobSpy-specific fields (may be unavailable for some sources)
  jobType?: 'fulltime' | 'parttime' | 'contract' | 'internship' | 'temporary';
  workArrangement?: 'remote' | 'hybrid' | 'onsite';
  postedAt?: string;
  emails?: string[];
  // Extracted/derived fields from description (clearly labelled as derived)
  derivedSkills?: string[];
  derivedExperienceYears?: string;
  derivedEducation?: string;
  derivedBenefits?: string[];
  derivedRequirements?: string[];

  createdAt: string;
  updatedAt: string;
}

export interface JobListResult {
  jobs: JobView[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function getJobs(
  filter: JobFilter,
  token?: string | null,
): Promise<JobListResult> {
  const params = new URLSearchParams();
  if (filter.q) params.set('q', filter.q);
  if (filter.savedState) params.set('savedState', filter.savedState);
  if (filter.remoteType) params.set('remoteType', filter.remoteType);
  if (filter.seniority) params.set('seniority', filter.seniority);
  if (filter.employmentType) params.set('employmentType', filter.employmentType);
  if (filter.descriptionStatus) params.set('descriptionStatus', filter.descriptionStatus);
  if (filter.qualityStatus) params.set('qualityStatus', filter.qualityStatus);
  if (filter.isClosed !== undefined) params.set('isClosed', String(filter.isClosed));
  if (filter.sources?.length) {
    filter.sources.forEach((s) => params.append('sources', s));
  }
  if (filter.minSalary !== undefined) params.set('minSalary', String(filter.minSalary));
  if (filter.maxSalary !== undefined) params.set('maxSalary', String(filter.maxSalary));
  if (filter.page) params.set('page', String(filter.page));
  if (filter.limit) params.set('limit', String(filter.limit));
  if (filter.sort) params.set('sort', filter.sort);
  if (filter.order) params.set('order', filter.order);
  return fetchJson<JobListResult>(`/api/jobs?${params.toString()}`, undefined, token);
}

export async function getJob(id: string, token?: string | null): Promise<JobView> {
  return fetchJson<JobView>(`/api/jobs/${encodeURIComponent(id)}`, undefined, token);
}

export async function deleteJob(id: string, token?: string | null): Promise<void> {
  return fetchJson<void>(`/api/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, token);
}

export async function deleteAllJobs(token?: string | null): Promise<{ deleted: number }> {
  return fetchJson<{ deleted: number }>('/api/jobs', {
    method: 'DELETE',
  }, token);
}

export interface NewJobInput {
  title: string;
  company?: string;
  description?: string;
  descriptionStatus?: JobView['descriptionStatus'];
  location?: JobLocation;
  salary?: JobSalary;
  remoteType?: JobView['remoteType'];
  seniority?: JobView['seniority'];
  employmentType?: JobView['employmentType'];
  departments?: string[];
  source?: JobView['provenance']['source'];
  sourceJobId?: string;
  canonicalUrl?: string;
  originalUrl?: string;
}

export async function addJob(
  input: NewJobInput,
  token?: string | null,
): Promise<{ job: { id: string; title: string } }> {
  return fetchJson<{ job: { id: string; title: string } }>('/api/jobs', {
    method: 'POST',
    body: JSON.stringify(input),
  }, token);
}

export interface ImportResult {
  imported: number;
  skipped: number;
  total: number;
  errors: string[];
}

export async function importJobs(
  format: 'csv' | 'json' | 'url',
  data: string,
  token?: string | null,
): Promise<ImportResult> {
  return fetchJson<ImportResult>('/api/jobs/import', {
    method: 'POST',
    body: JSON.stringify({ format, data }),
  }, token);
}

export interface UserJobUpdate {
  savedState?: JobView['savedState'];
  notes?: string;
  stage?:
    | 'saved'
    | 'preparing'
    | 'ready_for_review'
    | 'applied'
    | 'assessment'
    | 'interview'
    | 'offer'
    | 'rejected'
    | 'withdrawn';
}

export function saveJobDescription(jobId: string, description: string): Promise<JobView> {
  return fetchJson(`/api/jobs/${encodeURIComponent(jobId)}/description`, {
    method: 'PATCH',
    body: JSON.stringify({ description }),
  }, getAuthToken());
}

export function retryLinkedInDescription(jobId: string): Promise<JobView> {
  return fetchJson(`/api/jobs/${encodeURIComponent(jobId)}/description/refresh`, { method: 'POST' });
}

export async function updateUserJob(
  id: string,
  update: UserJobUpdate,
  token?: string | null,
): Promise<{
  savedState: JobView['savedState'];
  notes?: string;
  stage?: UserJobUpdate['stage'];
}> {
  return fetchJson<{
    savedState: JobView['savedState'];
    notes?: string;
    stage?: UserJobUpdate['stage'];
  }>(`/api/jobs/${encodeURIComponent(id)}/save-state`, {
    method: 'PATCH',
    body: JSON.stringify(update),
  }, token);
}

// ----- Documents -----

export interface DocumentView {
  id: string;
  ownerId: string;
  originalFilename: string;
  mimeType: string;
  size: number;
  checksum: string;
  documentType: 'resume' | 'cover-letter';
  textExtractionStatus: 'missing' | 'pending' | 'complete' | 'partial' | 'failed';
  extractedText?: string;
  createdAt: string;
}

// Backend response shape (from Mongoose)
interface RawDocument {
  _id: string;
  ownerId: string;
  originalFilename: string;
  mimeType: string;
  size: number;
  checksum: string;
  documentType: 'resume' | 'cover-letter';
  textExtractionStatus: 'missing' | 'pending' | 'complete' | 'partial' | 'failed';
  extractedText?: string;
  createdAt: string;
  updatedAt: string;
  gridFsFileId: string;
  version: number;
  previousVersions: unknown[];
  __v: number;
}

export interface UploadDocumentResponse {
  id: string;
  originalFilename: string;
  textExtractionStatus: string;
  extractedText?: string;
}

function transformDoc(raw: RawDocument): DocumentView {
  return {
    id: raw._id,
    ownerId: raw.ownerId,
    originalFilename: raw.originalFilename,
    mimeType: raw.mimeType,
    size: raw.size,
    checksum: raw.checksum,
    documentType: raw.documentType,
    textExtractionStatus: raw.textExtractionStatus,
    extractedText: raw.extractedText,
    createdAt: raw.createdAt,
  };
}

export async function getDocuments(): Promise<DocumentView[]> {
  const raw = await fetchJson<RawDocument[]>('/api/documents', undefined, getAuthToken());
  return raw.map(transformDoc);
}

export async function uploadDocument(
  file: File,
  documentType: 'resume' | 'cover-letter',
): Promise<UploadDocumentResponse> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetchWithSession(`/api/documents/upload?type=${documentType}`, {
    method: 'POST',
    body: form,
  });
  await requireOk(res);
  return (await res.json()) as UploadDocumentResponse;
}

export async function deleteDocument(id: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, getAuthToken());
}

export async function getOriginalDocumentFile(id: string, mode: 'download' | 'preview'): Promise<Blob> {
  const response = await fetchWithSession(`/api/documents/${encodeURIComponent(id)}/${mode}`);
  await requireOk(response);
  const file = await response.blob();
  // A preview blob has the web app's origin. Only allow supported document types.
  if (mode === 'preview' && ![
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ].includes(file.type)) {
    return file.slice(0, file.size, 'application/octet-stream');
  }
  return file;
}

// ----- Auth -----

export interface Credentials {
  email: string;
  password: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken?: string;
  user: {
    id: string;
    email: string;
    role?: string;
    accountStatus?: string;
    preferences?: unknown;
  };
}

async function requestAuth<T>(operation: 'login' | 'register' | 'logout', body: object): Promise<T> {
  return withAuthLock(async () => {
    const response = await fetch(`${API_BASE}/api/auth/${operation}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await requireOk(response);
    return response.json() as Promise<T>;
  });
}

export async function login(credentials: Credentials): Promise<AuthResponse> {
  return requestAuth('login', credentials);
}

export async function register(credentials: Credentials): Promise<AuthResponse> {
  return requestAuth('register', credentials);
}

export async function getMe(): Promise<AuthResponse['user']> {
  return fetchJson<AuthResponse['user']>('/api/auth/me', undefined, getAuthToken());
}

export async function logout(): Promise<{ ok: boolean }> {
  setSession(null);
  return requestAuth('logout', {});
}

// ----- Scrape (Phase 4) -----

export type ScrapeSessionStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'cancelled'
  | 'completed'
  | 'failed';

export type ScrapeEventType =
  | 'started'
  | 'source_started'
  | 'job_discovered'
  | 'job_saved'
  | 'job_skipped'
  | 'progress'
  | 'warning'
  | 'error'
  | 'cancelled'
  | 'complete';

export interface ScrapeSourceCount {
  source: string;
  fetched: number;
  valid: number;
  matchedFilters: number;
  duplicates: number;
  saved: number;
  skipped: number;
  failed: number;
  missingDescriptions: number;
}

export interface ScrapeSession {
  id: string;
  status: ScrapeSessionStatus;
  sources: string[];
  locations: string[];
  counts: ScrapeSourceCount[];
  totalFetched: number;
  totalSaved: number;
  totalSkipped: number;
  totalFailed: number;
  // Pagination fields for incremental scraping
  nextOffset: number;
  batchLimit: number;
  startedAt: string;
  completedAt?: string;
  cancelledAt?: string;
  cancelRequested: boolean;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScrapeEvent {
  type: ScrapeEventType;
  source?: string;
  message?: string;
  jobId?: string;
  jobTitle?: string;
  counts?: ScrapeSourceCount[];
  progress?: number;
  elapsedMs?: number;
  eta?: string;
  timestamp: string;
}

export interface AdapterDescriptor {
  sourceId: string;
  supportsQuery: boolean;
  supportsCompany: boolean;
  supportsLocation: boolean;
  sourcePolicies: {
    rateLimitMs: number;
    concurrency: number;
    timeoutMs: number;
    respectsRobots: boolean;
    requiresAuth: boolean;
  };
  configured: boolean;
  capabilities?: Partial<Record<string, SourceCapabilityStatus>>;
}

export interface CreateSessionRequest {
  filter?: JobFilter;
  sources: string[];
  locations?: string[];
}

export async function getAdapters(): Promise<{ adapters: AdapterDescriptor[] }> {
  return fetchJson<{ adapters: AdapterDescriptor[] }>('/api/scrape/adapters', undefined, getAuthToken());
}

export async function createScrapeSession(body: CreateSessionRequest): Promise<{
  id: string;
  status: ScrapeSessionStatus;
  sources: string[];
  createdAt: string;
}> {
  return fetchJson(`/api/scrape/sessions`, {
    method: 'POST',
    body: JSON.stringify(body),
  }, getAuthToken());
}

export async function getScrapeSession(id: string, signal?: AbortSignal): Promise<ScrapeSession> {
  return fetchJson<ScrapeSession>(`/api/scrape/sessions/${encodeURIComponent(id)}`, { signal });
}

export async function listScrapeSessions(): Promise<{ sessions: ScrapeSession[] }> {
  return fetchJson<{ sessions: ScrapeSession[] }>('/api/scrape/sessions', undefined, getAuthToken());
}

export async function cancelScrapeSession(id: string): Promise<{
  id: string;
  status: ScrapeSessionStatus;
  cancelRequested: boolean;
}> {
  return fetchJson(`/api/scrape/sessions/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  }, getAuthToken());
}

export async function runScrapeSession(
  id: string,
): Promise<{ id: string; status: ScrapeSessionStatus }> {
  return fetchJson(`/api/scrape/sessions/${encodeURIComponent(id)}/run`, {
    method: 'POST',
  }, getAuthToken());
}

export interface StreamController {
  close(): void;
}

export function scrapeEventStream(
  sessionId: string,
  onEvent: (event: ScrapeEvent) => void,
  onError?: (err: unknown) => void,
): StreamController {
  const controller = new AbortController();
  let closed = false;

  const promise = fetchWithSession(`/api/scrape/sessions/${encodeURIComponent(sessionId)}/events`, {
    headers: {
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
    signal: controller.signal,
  });

  promise.then(async (res) => {
    if (closed) return;
    if (!res.ok || !res.body) {
      if (onError) onError(new Error(`SSE stream failed (${res.status})`));
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) {
          if (!closed) onError?.(new Error('Scrape event connection closed.'));
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (chunk.startsWith('data: ')) {
            const payload = chunk.slice(6);
            try {
              onEvent(JSON.parse(payload) as ScrapeEvent);
            } catch {
              /* ignore malformed event */
            }
          }
        }
      }
    } catch (err) {
      if (!closed && onError) onError(err);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
  }).catch((err) => {
    if (!closed && onError) onError(err);
  });

  return {
    close: () => {
      closed = true;
      controller.abort();
    },
  };
}

// ----- AI / Phase 5 -----

export type AIProviderId = 'ollama' | 'fcc-proxy';

export interface AIProviderView {
  id: AIProviderId;
  name: string;
  enabled: boolean;
  reachable: boolean;
  latencyMs?: number;
  models: string[];
  error?: string;
}

export async function getProviders(): Promise<{ providers: AIProviderView[] }> {
  return fetchJson<{ providers: AIProviderView[] }>('/api/ai/providers', undefined, getAuthToken());
}

export async function getProviderHealth(
  providerId: AIProviderId,
): Promise<AIProviderView> {
  return fetchJson<AIProviderView>(
    `/api/ai/health/${encodeURIComponent(providerId)}`,
    undefined,
    getAuthToken(),
  );
}

export interface ScoreJobRequest {
  resumeId: string;
  provider?: AIProviderId;
}

export interface MatchReportView {
  id: string;
  jobId: string;
  resumeId: string;
  status: 'pending' | 'complete' | 'failed';
  matchScore: number;
  matchReport: Record<string, unknown>;
  provider: AIProviderId;
  model: string;
  generatedAt: string;
  errorMessage?: string;
}

/** Match report output (from AI scoring) */
export interface MatchReportOutput {
  fitSummary: string;
  requiredSkills: Array<{
    skill: string;
    requirement: 'required' | 'preferred';
    jdEvidence: string;
    resumeEvidence: string;
    status: 'met' | 'partial' | 'missing' | 'unknown';
  }>;
  relevantKeywords: string[];
  cautions: string[];
  suggestedImprovements: string[];
  matchScore: number;
  rubric: string;
}

export async function scoreJob(
  jobId: string,
  body: ScoreJobRequest,
): Promise<MatchReportView> {
  return fetchJson<MatchReportView>(
    `/api/ai/jobs/${encodeURIComponent(jobId)}/score`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    getAuthToken(),
  );
}

export async function getJobMatches(
  jobId: string,
): Promise<{ matches: MatchReportView[] }> {
  return fetchJson<{ matches: MatchReportView[] }>(
    `/api/ai/jobs/${encodeURIComponent(jobId)}/matches`,
    undefined,
    getAuthToken(),
  );
}

// ----- Resumes / Phase 6 -----

export interface ResumeTemplateView {
  id: string;
  ownerId: string;
  name: string;
  description?: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResumeTemplateDetail extends ResumeTemplateView {
  htmlTemplate: string;
  cssTemplate: string;
}

export interface CoverLetterTemplateView {
  id: string;
  ownerId: string;
  name: string;
  description?: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CoverLetterTemplateDetail extends CoverLetterTemplateView {
  htmlTemplate: string;
  cssTemplate: string;
}

export interface CanonicalResume {
  basics: {
    name: string;
    headline?: string | null;
    email?: string;
    phone?: string;
    location?: string;
    linkedin?: string;
    github?: string;
    website?: string;
    summary?: string;
  };
  skills: Array<{
    name: string;
    category?: string;
    level?: 'beginner' | 'intermediate' | 'advanced' | 'expert';
    evidence?: string;
  }>;
  experience: Array<{
    company: string;
    title: string;
    location?: string;
    startDate: string;
    endDate?: string;
    current: boolean;
    description: string;
    highlights: string[];
    technologies: string[];
  }>;
  education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy?: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    gpa?: string;
    highlights: string[];
  }>;
  projects: Array<{
    name: string;
    description: string;
    highlights: string[];
    technologies: string[];
    url?: string;
  }>;
  awards?: CanonicalResume['certifications'];
  certifications: Array<{
    name: string;
    issuer: string;
    date?: string;
    url?: string;
  }>;
  languages: Array<{
    language: string;
    proficiency?: 'native' | 'fluent' | 'conversational' | 'basic';
  }>;
}

export interface CanonicalCoverLetter {
  header: {
    senderName: string;
    senderEmail: string;
    senderPhone?: string;
    senderLocation?: string;
    recipientName?: string;
    recipientTitle?: string;
    companyName: string;
    companyAddress?: string;
    date: string;
  };
  salutation: string;
  body: string[];
  closing: string;
  signature: string;
  tone: 'professional' | 'enthusiastic' | 'confident' | 'conversational';
  length: 'concise' | 'standard' | 'detailed' | 'short' | 'medium' | 'long';
}

export interface TailoredResumeResponse {
  canonicalResume: CanonicalResume;
  originalCanonicalResume: CanonicalResume;
  originalText?: string;
  htmlPreview: string;
  changes: Array<{
    section: string;
    field: string;
    original?: string;
    proposed: string;
    reason: string;
    isNew: boolean;
  }>;
  warnings: string[];
  generatedDocumentId: string;
  resumeId?: string;
  autoScore?: MatchReportOutput;
  tracerLinks?: Record<string, string>;
  stages?: {
    keywordCoverage?: JobKeywordCoverage;
    analyze?: {
      fitScore: number;
      missingKeywords: Array<{ keyword: string; reason: string }>;
      analysis: string;
    };
    rewrite?: {
      summary?: string | null;
      experience: Array<{
        bullets: string[];
        suggested_bullets: string[];
        description: string;
      }>;
      skills: Record<string, string[]>;
    };
    ats?: {
      formatScore: number;
      keywordScore: number;
      semanticScore: number;
      overallScore: number;
      flags: Array<{
        type: string;
        severity: string;
        message: string;
        location: string;
      }>;
      recommendations: string[];
    };
    corrections?: Array<{
      pass: number;
      atsResult: {
        formatScore: number;
        keywordScore: number;
        semanticScore: number;
        overallScore: number;
        flags: Array<{
          type: string;
          severity: string;
          message: string;
          location: string;
        }>;
        recommendations: string[];
      };
      changesMade: string[];
    }>;
  };
}

export interface GeneratedCoverLetterResponse {
  canonicalCoverLetter: CanonicalCoverLetter;
  htmlPreview: string;
  warnings: string[];
  generatedDocumentId: string;
  tracerLinks?: Record<string, string>;
}

export interface TailorResumeInput {
  originalResumeId: string;
  jobId: string;
  matchReportId?: string;
  templateId?: string;
  instructions?: string;
}

export interface GenerateCoverLetterInput {
  originalResumeId: string;
  jobId: string;
  matchReportId?: string;
  templateId?: string;
  tone?: 'professional' | 'enthusiastic' | 'confident' | 'conversational';
  length?: 'short' | 'medium' | 'long';
  recipientName?: string;
  recipientTitle?: string;
  companyAddress?: string;
  instructions?: string;
}

export type GeneratedDocumentType = 'resume' | 'cover-letter';
export type GeneratedDocumentStatus = 'draft' | 'approved' | 'exported';

export interface GeneratedDocumentView {
  id: string;
  ownerId: string;
  jobId: string;
  originalResumeId: string;
  matchReportId?: string;
  resumeId?: string;
  type: GeneratedDocumentType;
  status: GeneratedDocumentStatus;
  canonicalContent: CanonicalResume | CanonicalCoverLetter;
  templateId?: string;
  templateName?: string;
  gridFsFileId?: string;
  fileName?: string;
  createdAt: string;
  updatedAt: string;
  exportedAt?: string;
}

export interface ResumeRevisionView {
  id: string;
  name: string;
  jobId?: string;
  jobTitle?: string;
  template: string;
  createdAt: string;
  isCurrent: boolean;
  changesCount?: number;
  atsScore?: number;
  canonicalResume?: CanonicalResume;
}

export interface ExportOptions {
  format: 'pdf' | 'docx' | 'html';
  margins?: { top: number; right: number; bottom: number; left: number };
  pageSize?: 'A4' | 'Letter';
}

export async function listResumeTemplates(): Promise<ResumeTemplateView[]> {
  return fetchJson<ResumeTemplateView[]>('/api/resumes/templates/resume', undefined, getAuthToken());
}

export async function listCoverLetterTemplates(): Promise<CoverLetterTemplateView[]> {
  return fetchJson<CoverLetterTemplateView[]>('/api/resumes/templates/cover-letter', undefined, getAuthToken());
}

export async function createResumeTemplate(input: {
  name: string;
  description?: string;
  htmlTemplate: string;
  cssTemplate: string;
  isDefault?: boolean;
}): Promise<ResumeTemplateView> {
  return fetchJson<ResumeTemplateView>('/api/resumes/templates/resume', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

export async function createCoverLetterTemplate(input: {
  name: string;
  description?: string;
  htmlTemplate: string;
  cssTemplate: string;
  isDefault?: boolean;
}): Promise<CoverLetterTemplateView> {
  return fetchJson<CoverLetterTemplateView>('/api/resumes/templates/cover-letter', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

export async function updateResumeTemplate(
  id: string,
  input: Partial<{ name: string; description: string; htmlTemplate: string; cssTemplate: string; isDefault: boolean }>,
): Promise<ResumeTemplateView | null> {
  return fetchJson<ResumeTemplateView>(`/api/resumes/templates/resume/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, getAuthToken());
}

export async function updateCoverLetterTemplate(
  id: string,
  input: Partial<{ name: string; description: string; htmlTemplate: string; cssTemplate: string; isDefault: boolean }>,
): Promise<CoverLetterTemplateView | null> {
  return fetchJson<CoverLetterTemplateView>(`/api/resumes/templates/cover-letter/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }, getAuthToken());
}

export async function deleteResumeTemplate(id: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(`/api/resumes/templates/resume/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, getAuthToken());
}

export async function deleteCoverLetterTemplate(id: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(`/api/resumes/templates/cover-letter/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, getAuthToken());
}

export async function getResumeTemplate(id: string): Promise<ResumeTemplateDetail | null> {
  return fetchJson<ResumeTemplateDetail>(`/api/resumes/templates/resume/${encodeURIComponent(id)}`, undefined, getAuthToken());
}

export async function getCoverLetterTemplate(id: string): Promise<CoverLetterTemplateDetail | null> {
  return fetchJson<CoverLetterTemplateDetail>(`/api/resumes/templates/cover-letter/${encodeURIComponent(id)}`, undefined, getAuthToken());
}

export async function tailorResume(input: TailorResumeInput): Promise<TailoredResumeResponse> {
  console.log('[API] tailorResume called', { input, token: getAuthToken() ? 'present' : 'MISSING' });
  return fetchJson<TailoredResumeResponse>('/api/resumes/tailor', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

export async function generateCoverLetter(input: GenerateCoverLetterInput): Promise<GeneratedCoverLetterResponse> {
  return fetchJson<GeneratedCoverLetterResponse>('/api/resumes/cover-letter', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

// ===== Async / Background Job API (Phase 6R.2) =====

export interface TailorResumeAsyncInput {
  baseResumeId: string; // Resume ID or "persona"
  jobId?: string;
  jdText?: string;
  templateId?: string;
  matchReportId?: string;
  instructions?: string;
}

export interface TailorResumeAsyncResponse {
  runId: string;
  deduplicated: boolean;
}

export interface CoverLetterAsyncInput {
  resumeId: string; // Resume ID or "persona"
  jobId?: string;
  jdText?: string;
  voiceId?: string;
  length?: 'concise' | 'standard' | 'detailed';
  templateId?: string;
  recipientName?: string;
  recipientTitle?: string;
  companyAddress?: string;
  instructions?: string;
  matchReportId?: string;
}

export interface CoverLetterAsyncResponse {
  runId: string;
  deduplicated: boolean;
}

export interface JobStatusResponse {
  inFlight: boolean;
}

export interface JobResultResponse<T> {
  status: 'pending' | 'running' | 'completed' | 'failed';
  runId: string;
  result?: T;
  error?: string;
}

/** Launch background resume tailoring (returns runId immediately) */
export async function tailorResumeAsync(input: TailorResumeAsyncInput): Promise<TailorResumeAsyncResponse> {
  return fetchJson<TailorResumeAsyncResponse>('/api/resumes/tailor/async', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

/** Check if resume tailoring is in-flight for a scope */
export async function checkTailorStatus(baseResumeId: string, jobId?: string): Promise<JobStatusResponse> {
  const params = new URLSearchParams();
  params.set('baseResumeId', baseResumeId);
  if (jobId) params.set('jobId', jobId);
  return fetchJson<JobStatusResponse>(`/api/resumes/tailor/status?${params.toString()}`, undefined, getAuthToken());
}

/** Get the result of a background tailoring job by runId */
export async function getTailorResult(runId: string, signal?: AbortSignal): Promise<JobResultResponse<TailoredResumeResponse>> {
  return fetchJson<JobResultResponse<TailoredResumeResponse>>(`/api/resumes/tailor/result/${encodeURIComponent(runId)}`, { signal });
}

/** Launch background cover letter generation (returns runId immediately) */
export async function generateCoverLetterAsync(input: CoverLetterAsyncInput): Promise<CoverLetterAsyncResponse> {
  return fetchJson<CoverLetterAsyncResponse>('/api/resumes/cover-letter/async', {
    method: 'POST',
    body: JSON.stringify(input),
  }, getAuthToken());
}

/** Check if cover letter generation is in-flight for a scope */
export async function checkCoverLetterStatus(resumeId: string, jobId?: string, voiceId?: string, length?: string): Promise<JobStatusResponse> {
  const params = new URLSearchParams();
  params.set('resumeId', resumeId);
  if (jobId) params.set('jobId', jobId);
  if (voiceId) params.set('voiceId', voiceId);
  if (length) params.set('length', length);
  return fetchJson<JobStatusResponse>(`/api/resumes/cover-letter/status?${params.toString()}`, undefined, getAuthToken());
}

/** Get the result of a background cover letter job by runId */
export async function getCoverLetterResult(runId: string): Promise<JobResultResponse<GeneratedCoverLetterResponse>> {
  return fetchJson<JobResultResponse<GeneratedCoverLetterResponse>>(`/api/resumes/cover-letter/result/${encodeURIComponent(runId)}`, undefined, getAuthToken());
}

/** Poll a background job until completion (with timeout and interval) */
export async function pollJobResult<T>(
  getResult: (runId: string) => Promise<JobResultResponse<T>>,
  runId: string,
  options?: { intervalMs?: number; timeoutMs?: number; onProgress?: (status: string) => void }
): Promise<JobResultResponse<T>> {
  const intervalMs = options?.intervalMs ?? 2000;
  const timeoutMs = options?.timeoutMs ?? 600000; // 10 minutes default (Ollama multi-stage pipeline can take longer)
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    const response = await getResult(runId);
    options?.onProgress?.(response.status);
    if (response.status === 'completed' || response.status === 'failed') return response;

    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Job polling timed out after ${timeoutMs}ms`);
}

export async function approveGeneratedDocument(id: string, canonicalResume?: CanonicalResume, confirmedCorrections?: ResumeFactCorrection[]): Promise<GeneratedDocumentView> {
  return fetchJson<GeneratedDocumentView>(`/api/resumes/generated/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: canonicalResume ? JSON.stringify({ canonicalResume, confirmedCorrections }) : undefined,
  }, getAuthToken());
}

export class ResumeSectionSuggestionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function suggestResumeSectionEdit(id: string, input: {
  kind: 'summary' | 'description' | 'bullet' | 'section'; original: string; evidence?: string; facts: string; existingWording?: string; hint?: string; keyword?: string;
  previousSuggestions?: string[];
  jdText?: string;
}, signal?: AbortSignal): Promise<{ text: string }> {
  const response = await fetchWithSession(`/api/resumes/generated/${encodeURIComponent(id)}/section-suggestion`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data?.text !== 'string') {
    throw new ResumeSectionSuggestionError(
      typeof data?.error === 'string' ? data.error : 'The AI wording request failed. You can edit the current wording directly.',
      response.status,
    );
  }
  return { text: data.text };
}

export function suggestResumeSkillCategories(id: string, skills: string[], signal?: AbortSignal) {
  return fetchJson<{ skills: Array<{ name: string; category?: string | null }> }>(
    `/api/resumes/generated/${encodeURIComponent(id)}/skill-categories`,
    { method: 'POST', body: JSON.stringify({ skills }), signal }, getAuthToken(),
  );
}

export async function exportGeneratedDocument(
  id: string,
  options: ExportOptions,
): Promise<{ blob: Blob; fileName: string; contentType: string }> {
  const res = await fetchWithSession(`/api/resumes/generated/${encodeURIComponent(id)}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  await requireOk(res);
  const blob = await res.blob();
  const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const fileNameMatch = disposition.match(/filename="?([^"]+)"?/);
  const fileName = fileNameMatch ? fileNameMatch[1] : `export.${options.format}`;
  return { blob, fileName, contentType };
}

export async function listGeneratedDocuments(jobId?: string): Promise<GeneratedDocumentView[]> {
  const params = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
  return fetchJson<GeneratedDocumentView[]>(`/api/resumes/generated${params}`, undefined, getAuthToken());
}

export async function getResumeRevisions(resumeId: string): Promise<{ revisions: ResumeRevisionView[] }> {
  return fetchJson<{ revisions: ResumeRevisionView[] }>(`/api/resumes/revisions/${encodeURIComponent(resumeId)}`, undefined, getAuthToken());
}

export async function getGeneratedDocument(id: string): Promise<GeneratedDocumentView> {
  return fetchJson<GeneratedDocumentView>(`/api/resumes/generated/${encodeURIComponent(id)}`, undefined, getAuthToken());
}

export async function deleteGeneratedDocument(id: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(`/api/resumes/generated/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, getAuthToken());
}

export { API_BASE };

export async function getGeneratedDocumentPreview(id: string): Promise<{ html: string }> {
  return fetchJson<{ html: string }>(`/api/resumes/generated/${encodeURIComponent(id)}/preview`, undefined, getAuthToken());
}

export type { ApplicationView, ApplicationWorkspace, ApplicationStatus } from '@jobnavigator/shared';

export interface GmailApplicationReply {
  id: string;
  subject?: string;
  receivedAt: string;
  jobId?: string;
  outcome: 'receipt' | 'assessment' | 'interview' | 'offer' | 'rejected' | 'unclear';
  url: string;
}

export interface GmailApplicationStatus {
  configured: boolean;
  connected: boolean;
  label: string;
  autoCheck: boolean;
  lastCheckedAt?: string;
  nextCheckAt?: string;
  checkError?: string;
  limited: boolean;
  replies: GmailApplicationReply[];
}

export const getGmailApplicationStatus = () => fetchJson<GmailApplicationStatus>('/api/applications/gmail');
export const connectApplicationGmail = () => fetchJson<{ url: string }>('/api/applications/gmail/connect', {
  method: 'POST', credentials: 'include',
});
export const checkApplicationGmail = () => fetchJson<GmailApplicationStatus>(
  '/api/applications/gmail/check', { method: 'POST' },
);
export const setApplicationGmailSchedule = (enabled: boolean) => fetchJson<GmailApplicationStatus>(
  '/api/applications/gmail/schedule', { method: 'PUT', body: JSON.stringify({ enabled }) },
);
export const disconnectApplicationGmail = () => fetchJson<GmailApplicationStatus & { revoked: boolean }>(
  '/api/applications/gmail', { method: 'DELETE' },
);
export const confirmApplicationGmailReply = (replyId: string, jobId: string) => fetchJson<import('@jobnavigator/shared').ApplicationView>(
  `/api/applications/gmail/replies/${encodeURIComponent(replyId)}/confirm`, { method: 'POST', body: JSON.stringify({ jobId }) },
);
export const dismissApplicationGmailReply = (replyId: string) => fetchJson<GmailApplicationStatus>(
  `/api/applications/gmail/replies/${encodeURIComponent(replyId)}`, { method: 'DELETE' },
);

export function listApplications(): Promise<import('@jobnavigator/shared').ApplicationView[]> {
  return fetchJson('/api/applications', undefined, getAuthToken());
}

export function getApplicationWorkspace(jobId: string): Promise<import('@jobnavigator/shared').ApplicationWorkspace> {
  return fetchJson(`/api/applications/jobs/${encodeURIComponent(jobId)}`, undefined, getAuthToken());
}

export function recordApplicationStatus(
  jobId: string, status: import('@jobnavigator/shared').RecordedApplicationStatus,
  confirmedSubmission?: true,
): Promise<import('@jobnavigator/shared').ApplicationView> {
  return fetchJson(`/api/applications/jobs/${encodeURIComponent(jobId)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, confirmedSubmission }),
  }, getAuthToken());
}

export function saveApplicationDraft(
  jobId: string, draft: import('@jobnavigator/shared').ApplicationDraft,
): Promise<import('@jobnavigator/shared').ApplicationView> {
  return fetchJson(`/api/applications/jobs/${encodeURIComponent(jobId)}/draft`, {
    method: 'PUT',
    body: JSON.stringify(draft),
  }, getAuthToken());
}

export function applicationAssist(
  jobId: string, action: 'get' | 'start' | 'continue' | 'stop', contact?: import('@jobnavigator/shared').ApplicationContact,
): Promise<import('@jobnavigator/shared').ApplicationAssistView> {
  const route = `/api/applications/jobs/${encodeURIComponent(jobId)}/assist`;
  const options: Record<typeof action, RequestInit> = {
    get: { method: 'GET' },
    start: { method: 'POST', body: JSON.stringify(contact) },
    continue: { method: 'POST', body: JSON.stringify({ confirmedReview: true }) },
    stop: { method: 'DELETE' },
  };
  return fetchJson(action === 'continue' ? `${route}/continue` : route, options[action], getAuthToken());
}

export interface ApplicantProfile {
  fullName?: string;
  email?: string;
  phone?: string;
  qaBank?: Array<{ question: string; answer: string }>;
}

export interface ResumeProfile {
  details: import('@jobnavigator/shared').ResumeProfileDetails;
  resume: CanonicalResume;
  ready?: boolean;
}

export async function getResumeProfile(): Promise<ResumeProfile | null> {
  const path = '/api/persona/resume-profile';
  const version = sessionVersion;
  try {
    return await fetchJson(path);
  } catch (error) {
    const unavailable = error instanceof TypeError ||
      (error instanceof ApiResponseError && [502, 503, 504].includes(error.status));
    if (!unavailable || version !== sessionVersion) throw error;
    await new Promise(resolve => setTimeout(resolve, 1500));
    if (version !== sessionVersion) throw error;
    return fetchJson(path);
  }
}

export function saveResumeProfile(profile: ResumeProfile): Promise<ResumeProfile> {
  return fetchJson('/api/persona/resume-profile', { method: 'PUT', body: JSON.stringify(profile) });
}

export function categorizeProfileSkills(text: string): Promise<{ skills: CanonicalResume['skills'] }> {
  return fetchJson('/api/persona/resume-profile/skill-categories', { method: 'POST', body: JSON.stringify({ text }) });
}

export async function importResumeProfile(file: File): Promise<ResumeProfile> {
  const data = new FormData();
  data.append('file', file);
  const response = await fetchWithSession('/api/persona/resume-profile/import', { method: 'POST', body: data });
  await requireOk(response);
  return response.json();
}

export function getApplicantProfile(): Promise<ApplicantProfile | null> {
  return fetchJson('/api/persona', undefined, getAuthToken());
}

export function saveApplicantProfile(profile: ApplicantProfile): Promise<ApplicantProfile> {
  return fetchJson('/api/persona', { method: 'PUT', body: JSON.stringify(profile) }, getAuthToken());
}
