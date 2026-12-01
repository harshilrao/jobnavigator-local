import { Types } from 'mongoose';
import {
  RecordedApplicationStatusSchema, type ApplicationStatus, type ApplicationView, type ApplicationWorkspace,
  type RecordedApplicationStatus,
} from '@jobnavigator/shared';
import { getJob, getUserJob, type JobView } from '../jobs/job.service';
import { UserJob } from '../jobs/job.model';
import { GeneratedDocument } from '../resumes/resume.model';
import { Application, type ApplicationRecord } from './application.model';

export class ApplicationError extends Error {
  constructor(message: string, public statusCode: number) { super(message); }
}

const documentStatuses = ['approved', 'exported'];

function publicUrl(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

function summaryFor(job: JobView) {
  const urls = [job.provenance.canonicalUrl, job.provenance.originalUrl, ...job.sources.map(source => source.url)];
  return {
    jobId: job.id, title: job.title, company: job.companyName, source: job.provenance.source,
    url: urls.map(publicUrl).find(Boolean),
  };
}

function asView(record: ApplicationRecord): ApplicationView {
  const status = record.status === 'submitting' ? 'unconfirmed'
    : record.status === 'queued' || record.status === 'preparing' ? 'action_required' : record.status;
  const updatedAt = record.updatedAt.toISOString();
  const timeline = record.timeline.map(event => ({ ...event, at: event.at.toISOString() }));
  if (status !== record.status) {
    timeline.push({
      status, at: updatedAt,
      message: status === 'unconfirmed'
        ? 'Check the posting or your email for confirmation before applying again.'
        : 'Open the posting to finish this application.',
    });
  }
  return {
    jobId: record.jobId.toString(),
    title: record.title,
    company: record.company,
    source: record.source,
    url: record.url,
    provider: record.provider,
    status,
    resumeId: record.resumeId?.toString(),
    coverLetterId: record.coverLetterId?.toString(),
    updatedAt,
    timeline,
  };
}

function history(status: ApplicationStatus, message: string) {
  return { $each: [{ status, at: new Date(), message }], $slice: -40 };
}

function transition(status: ApplicationStatus, message: string) {
  return {
    $set: { status },
    $unset: { lease: '' },
    $push: { timeline: history(status, message) },
  };
}

async function requireJob(ownerId: string, jobId: string) {
  const job = await getJob(ownerId, jobId);
  if (!job) throw new ApplicationError('Job not found.', 404);
  return job;
}

function legacyView(job: JobView, stage: string, updatedAt: Date): ApplicationView | undefined {
  const parsed = RecordedApplicationStatusSchema.safeParse(stage);
  if (!parsed.success) return undefined;
  return {
    ...summaryFor(job),
    status: parsed.data,
    updatedAt: updatedAt.toISOString(),
    timeline: [{ status: parsed.data, at: updatedAt.toISOString(), message: 'Status recorded in Jobs.' }],
  };
}

export async function listApplications(ownerId: string): Promise<ApplicationView[]> {
  const [records, legacy] = await Promise.all([
    Application.find({ ownerId }).sort({ updatedAt: -1 }).lean(),
    UserJob.find({ ownerId, stage: { $in: RecordedApplicationStatusSchema.options } }).lean(),
  ]);
  const current = new Set(records.map(record => record.jobId.toString()));
  const older = await Promise.all(legacy.filter(stage => !current.has(stage.jobId.toString())).map(async stage => {
    const job = await getJob(ownerId, stage.jobId.toString());
    return job && legacyView(job, stage.stage, stage.updatedAt);
  }));
  return [...records.map(asView), ...older.filter((item): item is ApplicationView => Boolean(item))]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getApplicationWorkspace(ownerId: string, jobId: string): Promise<ApplicationWorkspace> {
  if (!Types.ObjectId.isValid(jobId)) throw new ApplicationError('Job not found.', 404);
  const [job, record] = await Promise.all([getJob(ownerId, jobId), Application.findOne({ ownerId, jobId }).lean()]);
  if (!job) {
    if (!record) throw new ApplicationError('Job not found.', 404);
    const saved = asView(record);
    return {
      jobId: saved.jobId, title: saved.title, company: saved.company, source: saved.source,
      url: saved.url, provider: saved.provider, application: saved,
      unavailableReason: 'This posting was removed from Jobs.', documents: [],
    };
  }
  const summary = summaryFor(job);
  const [oldStage, documents] = await Promise.all([
    getUserJob(ownerId, jobId),
    GeneratedDocument.find({ ownerId, jobId, status: { $in: documentStatuses } })
      .select('type templateName updatedAt').sort({ updatedAt: -1 }).lean(),
  ]);
  return {
    ...summary,
    unavailableReason: job.isClosed ? 'This posting is closed.' : undefined,
    application: record ? asView(record) : oldStage ? legacyView(job, oldStage.stage, oldStage.updatedAt) : undefined,
    documents: documents.map(document => ({
      id: document._id.toString(), type: document.type, templateName: document.templateName,
      updatedAt: document.updatedAt.toISOString(),
    })),
  };
}

function duplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export async function recordApplicationStatus(ownerId: string, jobId: string, status: RecordedApplicationStatus) {
  const job = await requireJob(ownerId, jobId);
  const existing = await Application.findOne({ ownerId, jobId }).lean();
  if (existing?.status === status) return asView(existing);
  const summary = summaryFor(job);
  const message = 'Status updated by you.';
  try {
    if (existing) {
      const updated = await Application.findOneAndUpdate(
        { _id: existing._id, status: existing.status }, transition(status, message), { new: true },
      ).lean();
      if (!updated) throw new ApplicationError('Application changed. Refresh and try again.', 409);
      return asView(updated);
    }
    await Application.init();
    const record = await Application.create({
      ...summary, ownerId, status, timeline: [{ status, message, at: new Date() }],
    });
    return asView(record.toObject());
  } catch (error) {
    if (!duplicate(error)) throw error;
    throw new ApplicationError('Application changed or is tracked under another listing.', 409);
  }
}
