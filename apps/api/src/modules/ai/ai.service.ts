import { Types } from 'mongoose';
import { jobMatchVersion } from '@jobnavigator/shared';
import { Job } from '../jobs/job.model';
import { OriginalDocument } from '../documents/document.model';
import { MatchReport, type MatchReportDoc } from './ai.model';
import { reviewMatch } from './matchReport';
import { jobRankingBase } from '../resumes/tailor/resumeTailor.service';
import { postingMatch } from '../resumes/baseMatch';
import { getEnv } from '../../config/env';
import { getAiModelSettings } from '../settings/aiModelSettings';
import {
  createProvider,
  type AIProvider,
  type AIProviderId,
  textChecksum,
  PROMPT_VERSION,
} from './ai.provider';

/**
 * Score a job against a resume using the configured AI provider.
 * Returns the MatchReportDoc (cached when inputs unchanged).
 */
export async function scoreJob(
  ownerId: string,
  jobId: string,
  resumeId: string,
  providerId: AIProviderId = 'ollama'
): Promise<MatchReportDoc> {
  if (!Types.ObjectId.isValid(jobId)) throw new Error('Invalid job ID');
  if (!Types.ObjectId.isValid(resumeId)) throw new Error('Invalid resume ID');

  const job = await Job.findOne({ _id: jobId, ownerId }).exec();
  if (!job) throw new Error('Job not found');

  const resume = await OriginalDocument.findOne({
    _id: resumeId,
    ownerId,
    deletedAt: { $exists: false },
    documentType: 'resume',
  }).exec();
  if (!resume) throw new Error('Resume not found');

  if (resume.textExtractionStatus !== 'complete' || !resume.extractedText) {
    throw new Error('Resume text is not available. Upload a resume with extractable text first.');
  }

  const jdText = job.description?.trim() ?? '';
  if (!jdText) throw new Error('Cannot score without a job description.');
  const base = await jobRankingBase(ownerId, resumeId);
  if (!base?.originalText) throw new Error('Could not read the selected resume.');
  const resumeText = base.originalText;
  const match = postingMatch(base, job);
  if (!match) throw new Error('Cannot review a closed or blocked job description.');

  const resumeChecksum = textChecksum(resumeText);
  const jdChecksum = textChecksum(jdText);

  // Try cache first: same owner, job, resume, model, prompt version, same checksums.
  const provider = createProvider(providerId, providerId === 'fcc-proxy' ? await getAiModelSettings(ownerId) : undefined);
  const modelName = provider.modelName;

  const cached = await MatchReport.findOne({
    ownerId,
    jobId,
    resumeId,
    modelName,
    promptVersion: PROMPT_VERSION,
    archivedAt: { $exists: false },
    matchScore: match.score,
    resumeChecksum,
    jdChecksum,
    status: 'complete',
  }).exec();

  if (cached) return cached;

  // Upsert by unique key: find-or-create a pending report so re-scoring works
  // even when a previous attempt left a pending/failed document behind.
  // Match on the unique index key (ownerId, jobId, resumeId, modelName,
  // promptVersion) — NOT checksums, since they may differ between attempts.
  const report = await MatchReport.findOneAndUpdate(
    {
      ownerId,
      jobId,
      resumeId,
      modelName,
      promptVersion: PROMPT_VERSION,
    },
    {
      $setOnInsert: {
        ownerId: new Types.ObjectId(ownerId),
        jobId: new Types.ObjectId(jobId),
        resumeId: new Types.ObjectId(resumeId),
        provider: providerId,
        modelName,
        promptVersion: PROMPT_VERSION,
      },
      $set: { resumeChecksum, jdChecksum, scoringVersion: jobMatchVersion, status: 'pending', matchScore: null, matchReport: {} },
      $unset: { errorMessage: '' },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).exec();

  try {
    const parsed = await reviewMatch(provider, match, resumeText, jdText);

    report.matchScore = parsed.matchScore;
    report.matchReport = parsed;
    report.status = 'complete';
    report.generatedAt = new Date();
    await report.save();

    return report;
  } catch (err) {
    report.status = 'failed';
    report.errorMessage =
      err instanceof Error ? err.message : 'Failed to generate match report';
    await report.save();
    throw err;
  }
}

/** Never offer a report for a different version of the posting, resume or scorer. */
export async function getJobMatches(
  ownerId: string,
  jobId: string
): Promise<MatchReportDoc[]> {
  if (!Types.ObjectId.isValid(jobId)) return [];
  const job = await Job.findOne({ _id: jobId, ownerId }).select('description').lean();
  if (!job?.description) return [];
  const reports = await MatchReport.find({
    archivedAt: { $exists: false },
    ownerId, jobId, status: 'complete', promptVersion: PROMPT_VERSION, jdChecksum: textChecksum(job.description.trim()),
  }).sort({ generatedAt: -1, createdAt: -1 }).exec();
  if (!reports.length) return [];
  const uploads = await OriginalDocument.find({
    ownerId, _id: { $in: reports.map(report => report.resumeId) },
    documentType: 'resume', deletedAt: { $exists: false }, textExtractionStatus: 'complete',
  }).select('extractedText').lean();
  const checksums = new Map(uploads.map(doc => [doc._id.toString(), textChecksum(doc.extractedText ?? '')]));
  return reports.filter(report => checksums.get(report.resumeId.toString()) === report.resumeChecksum);
}

/** Get a single match report (owner-scoped). */
export async function getMatchReport(
  ownerId: string,
  reportId: string
): Promise<MatchReportDoc | null> {
  if (!Types.ObjectId.isValid(reportId)) return null;
  const report = await MatchReport.findOne({ _id: reportId, ownerId, promptVersion: PROMPT_VERSION, archivedAt: { $exists: false } })
    .select('jobId').lean();
  if (!report) return null;
  const matches = await getJobMatches(ownerId, report.jobId.toString());
  return matches.find(item => item.id === reportId) ?? null;
}

/** List available providers with health status. */
export async function listProviders(): Promise<
  Array<{
    id: AIProviderId;
    name: string;
    enabled: boolean;
    reachable: boolean;
    latencyMs?: number;
    models: string[];
    error?: string;
  }>
> {
  const providers: AIProvider[] = [createProvider('ollama'), createProvider('fcc-proxy')];
  const results = await Promise.all(
    providers.map(async (p) => {
      const health = await p.healthCheck();
      let models: string[] = [];
      if (health.reachable) {
        try {
          models = await p.listModels();
        } catch {
          models = [];
        }
      }
      return {
        id: p.id,
        name: p.name,
        enabled: p.id === 'ollama' ? true : isFccProxyEnabled(),
        reachable: health.reachable,
        latencyMs: health.latencyMs,
        models,
        error: health.error,
      };
    })
  );
  return results;
}

/** Provider health check (single). */
export async function getProviderHealth(
  providerId: AIProviderId
): Promise<{ reachable: boolean; latencyMs?: number; error?: string; models: string[] }> {
  const provider = createProvider(providerId);
  const health = await provider.healthCheck();
  let models: string[] = [];
  if (health.reachable) {
    try {
      models = await provider.listModels();
    } catch {
      models = [];
    }
  }
  return { ...health, models };
}

function isFccProxyEnabled(): boolean {
  return getEnv().FCC_PROXY_ENABLED === true;
}
