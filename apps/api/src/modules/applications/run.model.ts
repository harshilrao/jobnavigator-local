import mongoose, { Schema, type Types } from 'mongoose';
import type { AgentReport, ApplicationRunStatus, ApplicationRunStep, CanonicalResume, KeywordAddition, MatchBreakdown, ResumeComparison } from '@jobnavigator/shared';
import type { AutopilotRun } from '../resumes/autopilot/optimizer';
import type { CanonicalCoverLetter } from '../resumes/resume.model';

interface Preview {
  id: string;
  templateId: string;
  templateName: string;
  html: string;
}

export interface RunWork {
  agents?: AgentReport;
  suggestions?: { id: string; text: string }[];
  regenerate?: import('@jobnavigator/shared').DraftSection;
  skillCategories?: { name: string; category: string }[];
  inputHash: string;
  scoreVersion: number;
  sourceId: string;
  sourceName: string;
  original: MatchBreakdown;
  supportedTerms?: string[];
  comparison?: ResumeComparison;
  focus?: string[];
  optimizer: AutopilotRun;
  best: CanonicalResume;
  draft: CanonicalResume;
  useOriginal: boolean;
  additions?: (KeywordAddition & { addedSkills: string[]; previousSummary?: string | null })[];
  resume?: Preview;
  letter?: Preview & { content: CanonicalCoverLetter };
  questions: { question: string; answer: string }[];
  additional: string;
  applicationUpdatedAt?: string;
  approval?: { format: 'pdf' | 'docx'; includeLetter: boolean; digest: string; at: string; revision: number };
}

export interface RunRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  jobId: Types.ObjectId;
  resumeId: string;
  title: string;
  company?: string;
  target: string;
  destination?: string;
  assisted: boolean;
  fcc?: boolean;
  active: boolean;
  revision: number;
  status: ApplicationRunStatus;
  step: ApplicationRunStep;
  message: string;
  events: { at: Date; message: string }[];
  retries: number;
  dueAt: Date;
  lease?: string;
  leaseUntil?: Date;
  work?: RunWork;
  updatedAt: Date;
}

const schema = new Schema<RunRecord>({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  jobId: { type: Schema.Types.ObjectId, required: true },
  resumeId: { type: String, required: true },
  title: String, company: String, target: { type: String, required: true }, destination: String,
  assisted: Boolean, fcc: Boolean, active: { type: Boolean, default: true },
  revision: { type: Number, default: 0 },
  step: { type: String, default: 'check' }, status: { type: String, default: 'running' },
  dueAt: { type: Date, default: Date.now }, retries: { type: Number, default: 0 },
  lease: String, leaseUntil: Date, work: Schema.Types.Mixed, message: String,
  events: [{ _id: false, at: Date, message: String }],
}, { timestamps: true, minimize: false });

const activeOnly = { unique: true, partialFilterExpression: { active: true } };
schema.index({ ownerId: 1, jobId: 1 }, activeOnly);
schema.index({ ownerId: 1, target: 1 }, activeOnly);
schema.index({ status: 1, dueAt: 1, leaseUntil: 1 });
export const ApplicationRun = mongoose.models.ApplicationRun as mongoose.Model<RunRecord> | undefined
  ?? mongoose.model<RunRecord>('ApplicationRun', schema);
