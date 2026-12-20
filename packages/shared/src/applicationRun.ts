import { z } from 'zod';
import type { MatchBreakdown, ResumeQuality } from './resumeMatch';
import type { CanonicalResume } from './resumes';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
export const StartApplicationRunSchema = z.object({
  jobId: id, resumeId: z.union([id, z.literal('persona')]),
}).strict();

const revision = z.number().int().nonnegative();
const answers = z.array(z.string().trim().max(2000)).max(30);
const additional = z.string().trim().max(8000);
export const KeywordSelectionSchema = z.object({
  revision,
  terms: z.array(z.string().trim().min(1).max(100)).min(1).max(8),
  target: z.string().regex(/^(summary|(?:experience|projects):\d+)$/),
}).strict();
export const KeywordSuggestionSchema = KeywordSelectionSchema.extend({
  notes: z.string().trim().max(600).optional(),
});
export type KeywordSelection = z.infer<typeof KeywordSelectionSchema>;
export type KeywordSuggestion = z.infer<typeof KeywordSuggestionSchema>;
export interface KeywordPreview {
  sentence: string;
  score: number | null;
  coverage?: KeywordCoverage;
  source: 'ollama' | 'template' | 'reference';
}
export interface KeywordCoverage {
  covered: number;
  total: number;
  needed: number;
  percent: number | null;
  preferred: { covered: number; total: number };
  missing: string[];
  requiredMissing: string[];
}
export interface ReferenceResume {
  summary: string;
  skills: string[];
  sections: { id: string; title: string; bullets: string[] }[];
}
export interface ComparisonFinding {
  claim: string;
  target: string;
  terms: string[];
  decision: 'rewrite' | 'confirm' | 'exclude' | 'duplicate' | 'skill';
  sourceId?: string;
  quote?: string;
  applied?: string;
}
export interface ResumeComparison {
  passes: { reference: ReferenceResume; findings?: ComparisonFinding[] }[];
  fallback?: 'writer' | 'reviewer' | 'revision';
  skipped?: string[];
}
export interface KeywordAddition {
  terms: string[];
  target: string;
  sentence: string;
  confirmedAt?: string;
  revision?: number;
}
export const ApplicationRunActionSchema = z.union([
  KeywordSelectionSchema.extend({ action: z.literal('addKeywords'), answers, additional,
    sentence: z.string().trim().min(3).max(700), confirmed: z.literal(true) }),
  z.object({ action: z.literal('undoKeywords'), revision, answers, additional }).strict(),
  z.object({ action: z.enum(['compare', 'skipSuggestions']), revision, answers, additional }).strict(),
  z.object({ action: z.enum(['pause', 'resume', 'retry', 'cancel', 'skipLetter']), revision }).strict(),
  z.object({ action: z.literal('edit'), revision, answers, additional,
    summary: z.string().trim().max(5000), useOriginal: z.boolean() }).strict(),
  z.object({ action: z.literal('approve'), revision, answers, additional,
    includeLetter: z.boolean(), format: z.enum(['pdf', 'docx']) }).strict(),
]);
export type ApplicationRunAction = z.infer<typeof ApplicationRunActionSchema>;
export type ApplicationRunStatus = 'running' | 'paused' | 'needs_input' | 'failed' | 'review'
  | 'finalizing' | 'ready' | 'cancelled' | 'blocked';
export type ApplicationRunStep = 'check' | 'reference' | 'compare' | 'confirm' | 'optimize' | 'letter' | 'review' | 'export' | 'handoff';

export interface ApplicationRunSummary {
  id: string;
  jobId: string;
  resumeId: string;
  title: string;
  company?: string;
  destination?: string;
  assisted: boolean;
  revision: number;
  status: ApplicationRunStatus;
  step: ApplicationRunStep;
  message: string;
  updatedAt: string;
}

export interface ApplicationRunView extends ApplicationRunSummary {
  sourceName?: string;
  original?: MatchBreakdown;
  tailored?: MatchBreakdown;
  quality?: ResumeQuality;
  coverage?: KeywordCoverage;
  eligibility?: string[];
  optimizerMessage?: string;
  events: { at: string; message: string }[];
  review?: {
    resumeHtml: string;
    letterHtml?: string;
    questions: { question: string; answer: string }[];
    additional: string;
    summary: string;
    contact: Pick<CanonicalResume['basics'], 'name' | 'email' | 'phone'>;
    useOriginal: boolean;
    keywordTargets?: { id: string; label: string }[];
    comparison?: ResumeComparison;
    suggestedTerms?: string[];
    additions?: KeywordAddition[];
    warnings: string[];
    changes: { section: string; field: string; original?: string | null; proposed: string }[];
  };
  files?: { resume: string; letter?: string; format: 'pdf' | 'docx' };
}
