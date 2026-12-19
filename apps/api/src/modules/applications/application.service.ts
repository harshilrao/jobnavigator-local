import { Types } from 'mongoose';
import {
  ApplicationContactSchema, RecordedApplicationStatusSchema, type ApplicationStatus, type ApplicationView, type ApplicationWorkspace,
  type RecordedApplicationStatus, type ApplicationDraft,
} from '@jobnavigator/shared';
import { getJob, getUserJob, type JobView } from '../jobs/job.service';
import { UserJob } from '../jobs/job.model';
import { GeneratedDocument, type CanonicalResume } from '../resumes/resume.model';
import { Application, type ApplicationRecord } from './application.model';
import { applicationFormUrl } from './application-form';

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

export function destinationKey(value?: string) {
  if (!value || !publicUrl(value)) return;
  const url = new URL(applicationFormUrl(value) ?? value);
  const indeed = /(^|\.)indeed\.com$/i.test(url.hostname) && url.searchParams.get('jk');
  if (indeed) return 'indeed:' + indeed;
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_.*|gh_src|source|ref|trk|trackingId|fbclid|gclid)$/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  const path = url.pathname.replace(/\/+$/, '');
  if (!url.search && !url.hash && /^\/?(?:careers|jobs|apply)?$/i.test(path)) return;
  return url.host + path + url.search + url.hash;
}

export function applicationDestination(job: JobView) {
  const urls = [job.provenance.canonicalUrl, job.provenance.originalUrl, ...job.sources.map(source => source.url)];
  const url = urls.map(applicationFormUrl).find(Boolean) ?? urls.map(publicUrl).find(Boolean);
  return { url, targetKey: destinationKey(url) };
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
    : record.status === 'queued' ? 'action_required' : record.status;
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
    notes: record.notes,
    answers: record.answers,
    updatedAt,
    timeline,
  };
}

function history(status: ApplicationStatus, message: string, sourceUrl?: string) {
  return { $each: [{ status, at: new Date(), message, sourceUrl }], $slice: -40 };
}

function transition(status: ApplicationStatus, message: string, sourceUrl?: string) {
  return {
    $set: { status },
    $unset: { lease: '' },
    $push: { timeline: history(status, message, sourceUrl) },
  };
}

async function requireJob(ownerId: string, jobId: string) {
  if (!Types.ObjectId.isValid(jobId)) throw new ApplicationError('Job not found.', 404);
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
  const destination = applicationDestination(job);
  const changed = !!record?.targetKey && record.url !== destination.url;
  const [oldStage, documents, selected] = await Promise.all([
    getUserJob(ownerId, jobId),
    GeneratedDocument.find({ ownerId, jobId, status: { $in: documentStatuses } })
      .select('type templateName fileName updatedAt').sort({ updatedAt: -1 }).lean(),
    record?.status === 'ready_for_review' && record.resumeId
      ? GeneratedDocument.findOne({ ownerId, jobId, _id: record.resumeId, type: 'resume', status: { $in: documentStatuses } })
        .select('canonicalContent.basics').lean() : null,
  ]);
  const contact = (selected?.canonicalContent as CanonicalResume | undefined)?.basics;
  const parsed = contact && ApplicationContactSchema.safeParse({
    fullName: contact.name || undefined, email: contact.email || undefined, phone: contact.phone || undefined,
  });
  return {
    ...summary,
    resumeContact: parsed?.success ? parsed.data : undefined,
    url: changed ? undefined : record?.targetKey ? record.url : summary.url,
    unavailableReason: job.isClosed ? 'This posting is closed.' : changed ? 'The application link changed. Verify the new destination in Jobs.' : undefined,
    assistUrl: job.isClosed || changed ? undefined : [summary.url, job.provenance.originalUrl, ...job.sources.map(source => source.url)]
      .map(applicationFormUrl).find(Boolean),
    application: record ? asView(record) : oldStage ? legacyView(job, oldStage.stage, oldStage.updatedAt) : undefined,
    documents: documents.map(document => ({
      id: document._id.toString(), type: document.type, templateName: document.templateName, fileName: document.fileName,
      updatedAt: document.updatedAt.toISOString(),
    })),
  };
}

function duplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export async function saveApplicationDraft(ownerId: string, jobId: string, draft: ApplicationDraft,
  expected?: { updatedAt?: string; destination?: string }) {
  const job = await requireJob(ownerId, jobId);
  const [existing, oldStage, documents] = await Promise.all([
    Application.findOne({ ownerId, jobId }).lean(),
    getUserJob(ownerId, jobId),
    GeneratedDocument.find({
      ownerId, jobId, status: { $in: documentStatuses },
      _id: { $in: [draft.resumeId, draft.coverLetterId].filter(Boolean) },
    }).select('type').lean(),
  ]);
  if (
    (draft.resumeId && !documents.some(doc => doc._id.equals(draft.resumeId) && doc.type === 'resume'))
    || (draft.coverLetterId && !documents.some(doc => doc._id.equals(draft.coverLetterId) && doc.type === 'cover-letter'))
  ) {
    throw new ApplicationError('Select approved document versions for this job.', 400);
  }

  const destination = applicationDestination(job);
  if (expected && (existing?.updatedAt.toISOString() !== expected.updatedAt || job.isClosed ||
    destination.url !== expected.destination)) {
    throw new ApplicationError('The application or destination changed. Review the package again.', 409);
  }
  const status = existing?.status ?? (oldStage && legacyView(job, oldStage.stage, oldStage.updatedAt)?.status);
  if (status && !['saved', 'preparing', 'ready_for_review'].includes(status)) {
    throw new ApplicationError('This application already has a recorded outcome or submission attempt.', 409);
  }
  const { resumeId, coverLetterId, ...details } = draft;
  const message = draft.status === 'ready_for_review' ? 'Marked ready for your review.' : 'Application draft saved.';
  try {
    if (existing) {
      const updated = await Application.findOneAndUpdate(
        { _id: existing._id, ownerId, updatedAt: existing.updatedAt, status: existing.status },
        {
          $set: { ...details, resumeId, coverLetterId, ...(expected && { ...summaryFor(job), ...destination }) },
          ...(expected && !destination.targetKey && { $unset: { targetKey: '' } }),
          ...(status !== draft.status && { $push: { timeline: history(draft.status, message) } }),
        },
        { new: true },
      ).lean();
      if (!updated) throw new ApplicationError('Application changed. Refresh and try again.', 409);
      return asView(updated);
    }
    await Application.init();
    const record = await Application.create({
      ...summaryFor(job), ...details, ownerId, resumeId, coverLetterId, ...(expected && destination),
      timeline: [{ status: draft.status, message, at: new Date() }],
    });
    return asView(record.toObject());
  } catch (error) {
    if (!duplicate(error)) throw error;
    throw new ApplicationError('Application changed. Refresh and try again.', 409);
  }
}

export async function recordUnconfirmedAttempt(ownerId: string, jobId: string) {
  if (!Types.ObjectId.isValid(jobId)) throw new ApplicationError('Application not found.', 404);
  const record = await Application.findOneAndUpdate(
    { ownerId, jobId, status: 'ready_for_review' },
    transition('unconfirmed', 'You reported a submission attempt. Check for a receipt before trying again.'),
    { new: true },
  ).lean();
  if (!record) throw new ApplicationError('Refresh the application before recording an attempt.', 409);
  return asView(record);
}

export async function recordApplicationStatus(
  ownerId: string, jobId: string, status: RecordedApplicationStatus, gmailEvidence?: { url: string; receivedAt: string },
) {
  const job = await requireJob(ownerId, jobId);
  const existing = await Application.findOne({ ownerId, jobId }).lean();
  if (existing?.status === status) return asView(existing);
  if (gmailEvidence) {
    const previous = existing?.timeline.filter(event => RecordedApplicationStatusSchema.safeParse(event.status).success).at(-1)?.at;
    const legacy = existing ? null : await getUserJob(ownerId, jobId);
    const lastOutcome = previous ?? (legacy && RecordedApplicationStatusSchema.safeParse(legacy.stage).success ? legacy.updatedAt : undefined);
    if (lastOutcome && (status === 'applied' || lastOutcome.getTime() > Date.parse(gmailEvidence.receivedAt))) {
      throw new ApplicationError('A newer outcome is already recorded. Review the timeline before changing it.', 409);
    }
  }
  const summary = summaryFor(job);
  const message = gmailEvidence ? 'You confirmed this update from Gmail.'
    : status === 'applied' ? 'You confirmed the application was submitted.' : 'Status updated by you.';
  try {
    if (existing) {
      const updated = await Application.findOneAndUpdate(
        { _id: existing._id, ownerId, status: existing.status, updatedAt: existing.updatedAt },
        transition(status, message, gmailEvidence?.url), { new: true },
      ).lean();
      if (!updated) throw new ApplicationError('Application changed. Refresh and try again.', 409);
      return asView(updated);
    }
    await Application.init();
    const record = await Application.create({
      ...summary, ownerId, status, timeline: history(status, message, gmailEvidence?.url).$each,
    });
    return asView(record.toObject());
  } catch (error) {
    if (!duplicate(error)) throw error;
    throw new ApplicationError('Application changed or is tracked under another listing.', 409);
  }
}
