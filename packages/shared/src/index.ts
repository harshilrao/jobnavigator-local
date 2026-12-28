import { z } from 'zod';

/**
 * Shared validation schemas and types used by API and web.
 * Kept dependency-free (only Zod) so both workspaces can import safely.
 */

export const HealthResponseSchema = z.object({
  status: z.string(),
  version: z.string(),
  uptime: z.number(),
  database: z.object({
    connected: z.boolean(),
    status: z.string(),
    name: z.string().optional(),
  }),
  ollama: z.object({
    reachable: z.boolean(),
    url: z.string(),
    model: z.string().optional(),
  }),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const DemoResponseSchema = z.object({
  message: z.string(),
  env: z.string().optional(),
  fixtures: z.object({
    stats: z.object({
      savedJobs: z.number(),
      searches: z.number(),
      applications: z.number(),
    }),
    sources: z.array(z.string()),
  }),
  timestamp: z.string(),
});

export type DemoResponse = z.infer<typeof DemoResponseSchema>;

// Version shared by API and web so the UI can render the build version.
export const APP_VERSION = '0.1.0';

export const healthCheck = (input: unknown): HealthResponse => {
  return HealthResponseSchema.parse(input);
};

export const demoCheck = (input: unknown): DemoResponse => {
  return DemoResponseSchema.parse(input);
};

// --- Shared job filter (single source of truth for API + web) ---
export { JobFilterSchema, type JobFilter, type ParsedJobFilter } from './filter';
export { JobSpyFilterSchema, ScrapeSourceSchema } from './filter';
export type {
  ScrapeSource,
  ScrapeSourceDescriptor,
  ScrapeSourceAdapter,
  SourcePolicies,
  SourceCapability,
  SourceCapabilityStatus,
  FetchJobsParams,
  FetchJobsResult,
  RawJob,
  JobDetail,
  JobSpyFilter,
} from './filter';

// --- Shared resume/cover letter types (Phase 6) ---
export {
  GeneratedDocumentTypeSchema,
  GeneratedDocumentStatusSchema,
  ResumeTemplateSchema,
  CoverLetterTemplateSchema,
  CanonicalResumeSchema,
  CanonicalCoverLetterSchema,
  TailorResumeInputSchema,
  GenerateCoverLetterInputSchema,
  TailoredResumeResponseSchema,
  RawTailoredResumeResponseSchema,
  GeneratedCoverLetterResponseSchema,
  RawGeneratedCoverLetterResponseSchema,
  ExportOptionsSchema,
  GeneratedDocumentViewSchema,
  ResumeTemplateViewSchema,
  CoverLetterTemplateViewSchema,
} from './resumes';
export type {
  GeneratedDocumentType,
  GeneratedDocumentStatus,
  ResumeTemplate,
  CoverLetterTemplate,
  CanonicalResume,
  CanonicalCoverLetter,
  TailorResumeInput,
  GenerateCoverLetterInput,
  TailoredResumeResponse,
  RawTailoredResumeResponse,
  GeneratedCoverLetterResponse,
  RawGeneratedCoverLetterResponse,
  ExportOptions,
  GeneratedDocumentView,
  ResumeTemplateView,
  CoverLetterTemplateView,
} from './resumes';

export { renderDocumentTemplate, roleTitle, experienceHeading } from './documentTemplate';
export { resumeText, resumeSummary, resumeEntry, resumeExperienceEntry, resumeContributionKey, parseResumeSectionWording, removeResumeHighlight, resumeSkillCategory, categoryForNewSkill, uniqueResumeSkills, groupResumeSkills } from './resumePresentation';
export { normalizeResumeEducation } from './resumeEducation';
export {
  ApplicationStatusSchema,
  ApplicationDraftSchema,
  ApplicationContactSchema,
  type ApplicationContact,
  type ApplicationAssistView,
  type ApplicationDraft,
  RecordedApplicationStatusSchema,
  RecordApplicationStatusSchema,
  type ApplicationStatus,
  type ApplicationProvider,
  type ApplicationEvent,
  type ApplicationView,
  type ApplicationWorkspace,
  type RecordedApplicationStatus,
} from './applications';

export {
  auditJobKeywordCoverage,
  classifyJobKeywords,
  responsibilityTerms,
  containsJobKeyword,
  keywordEvidenceIn,
  postingSkillLists,
  postingSections,
  jobKeywordSpellings,
  findJobKeywords,
  resumeKeywordEvidence,
  type JobKeywordCoverage,
} from './resumeKeywords';
export { reviewResumeFacts, type ResumeFactCorrection } from './resumeFactReview';
export { summaryContext, summaryFocus } from './resumeSummaryFocus';
export { experienceMonths } from './experienceMonths';
export * from './resumeWatcher';
export * from './summaryWatch';
export * from './resumeMatch';
export * from './resumeAutopilot';
export * from './applicationRun';
export * from './chatgpt';
export * from './aiModelSettings';
export * from './maintenance';

export type { UsageSummary, UsageTotals } from './usage';
