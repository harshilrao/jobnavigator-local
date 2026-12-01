import { randomUUID } from 'node:crypto';
import { Types, type FilterQuery } from 'mongoose';
import {
  RecordedApplicationStatusSchema, type ApplicationStatus, type ApplicationView, type ApplicationWorkspace,
  type QueueApplication, type RecordedApplicationStatus,
} from '@jobnavigator/shared';
import { getJob, getUserJob, type JobView } from '../jobs/job.service';
import { UserJob } from '../jobs/job.model';
import { Persona } from '../persona/persona.model';
import { GeneratedDocument, type CanonicalResume, type GeneratedDocumentDoc } from '../resumes/resume.model';
import { approveGeneratedDocument, previewGeneratedDocument } from '../resumes/resume.service';
import { generateCoverLetterDraft } from '../resumes/tailor/coverLetterGenerate.service';
import { exportHtmlToPdf } from '../resumes/pdfExport';
import { Application, type ApplicationRecord } from './application.model';
import { applicationTarget, publicUrl } from './applicationTargets';
import { normalizedLabel, submitHostedApplication } from './hostedApplication';

export class ApplicationError extends Error {
  constructor(message: string, public statusCode: number) { super(message); }
}

const inFlight = ['queued', 'preparing', 'submitting'];
const documentStatuses = ['approved', 'exported'];
const canAutomate = () => process.env.APPLICATION_AUTOMATION_ENABLED !== 'false';
const expirationMs = 10 * 60_000;

function details(job: JobView) {
  const urls = [job.provenance.canonicalUrl, job.provenance.originalUrl, ...job.sources.map(source => source.url)];
  const target = urls.map(applicationTarget).find(Boolean);
  return {
    summary: {
      jobId: job.id, title: job.title, company: job.companyName, source: job.provenance.source,
      url: target?.url ?? urls.map(publicUrl).find(Boolean)?.href, provider: target?.provider,
    },
    target,
  };
}

function asView(record: ApplicationRecord): ApplicationView {
  return {
    jobId: record.jobId.toString(),
    title: record.title,
    company: record.company,
    source: record.source,
    url: record.url,
    provider: record.provider,
    status: record.status,
    resumeId: record.resumeId?.toString(),
    coverLetterId: record.coverLetterId?.toString(),
    updatedAt: record.updatedAt.toISOString(),
    timeline: record.timeline.map(event => ({ ...event, at: event.at.toISOString() })),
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
    ...details(job).summary,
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
  const { summary, target } = details(job);
  const [oldStage, documents] = await Promise.all([
    getUserJob(ownerId, jobId),
    GeneratedDocument.find({ ownerId, jobId, status: { $in: documentStatuses } })
      .select('type templateName updatedAt').sort({ updatedAt: -1 }).lean(),
  ]);
  return {
    ...summary,
    unavailableReason: job.isClosed ? 'This posting is closed.'
      : !canAutomate() ? 'Automatic submission is disabled in the API configuration.'
      : !target ? 'This posting uses an external application page. Open the posting to apply and track the outcome here.'
      : undefined,
    application: record ? asView(record) : oldStage ? legacyView(job, oldStage.stage, oldStage.updatedAt) : undefined,
    documents: documents.map(document => ({
      id: document._id.toString(), type: document.type, templateName: document.templateName,
      updatedAt: document.updatedAt.toISOString(),
    })),
  };
}

function approvedDocument(ownerId: string, jobId: string, id: string, type: GeneratedDocumentDoc['type']) {
  return GeneratedDocument.findOne({ _id: id, ownerId, jobId, type, status: { $in: documentStatuses } }).lean();
}

function duplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export async function queueApplication(ownerId: string, jobId: string, input: QueueApplication): Promise<ApplicationView> {
  const job = await requireJob(ownerId, jobId);
  const { summary, target } = details(job);
  if (job.isClosed || !canAutomate() || !target) {
    throw new ApplicationError('Automatic submission is unavailable for this posting.', 409);
  }
  const [resume, letter, legacy] = await Promise.all([
    approvedDocument(ownerId, jobId, input.resumeId, 'resume'),
    input.coverLetterId && approvedDocument(ownerId, jobId, input.coverLetterId, 'cover-letter'),
    getUserJob(ownerId, jobId),
  ]);
  if (!resume || (input.coverLetterId && !letter)) {
    throw new ApplicationError('Select approved documents generated for this job.', 400);
  }
  if (legacy && RecordedApplicationStatusSchema.safeParse(legacy.stage).success) {
    throw new ApplicationError('An application is already recorded for this job.', 409);
  }

  await Application.init();
  const existing = await Application.findOne({ ownerId, $or: [{ jobId }, { targetKey: target.key }] }).lean();
  if (existing && (existing.jobId.toString() !== jobId || existing.status !== 'action_required')) {
    if (existing.jobId.toString() !== jobId) {
      throw new ApplicationError('An application for the same employer posting is already tracked.', 409);
    }
    return asView(existing);
  }

  const selection = {
    status: 'queued' as const, resumeId: new Types.ObjectId(input.resumeId),
    coverLetterId: input.coverLetterId ? new Types.ObjectId(input.coverLetterId) : undefined,
    generateCoverLetter: input.generateCoverLetter && !input.coverLetterId,
    targetKey: target.key,
  };
  const event = { status: 'queued' as const, at: new Date(), message: 'Automatic submission authorized.' };
  try {
    if (existing) {
      const updated = await Application.findOneAndUpdate(
        { _id: existing._id, status: 'action_required' },
        {
          $set: { ...summary, ...selection },
          $unset: input.coverLetterId ? { lease: '' } : { lease: '', coverLetterId: '' },
          $push: { timeline: history('queued', event.message) },
        },
        { new: true },
      ).lean();
      return asView(updated ?? await Application.findById(existing._id).lean().orFail());
    }
    const record = await Application.create({ ...summary, ...selection, ownerId, timeline: [event] });
    return asView(record.toObject());
  } catch (error) {
    if (!duplicate(error)) throw error;
    const record = await Application.findOne({ ownerId, jobId }).lean();
    if (record) return asView(record);
    throw new ApplicationError('An application for the same employer posting is already tracked.', 409);
  }
}

export async function recordApplicationStatus(ownerId: string, jobId: string, status: RecordedApplicationStatus) {
  const job = await requireJob(ownerId, jobId);
  const existing = await Application.findOne({ ownerId, jobId }).lean();
  if (existing && inFlight.includes(existing.status)) {
    throw new ApplicationError('Wait for the automatic attempt to finish before recording an outcome.', 409);
  }
  if (existing?.status === status) return asView(existing);
  const { summary, target } = details(job);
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
      ...summary, ownerId, status, targetKey: target?.key, timeline: [{ status, message, at: new Date() }],
    });
    return asView(record.toObject());
  } catch (error) {
    if (!duplicate(error)) throw error;
    throw new ApplicationError('Application changed or is tracked under another listing.', 409);
  }
}

async function pdf(ownerId: string, id: string): Promise<Buffer> {
  const html = await previewGeneratedDocument(ownerId, id);
  if (!html) throw new ApplicationError('An approved attachment is no longer available.', 409);
  return exportHtmlToPdf(html, { pageSize: 'Letter' });
}

async function recoverExpiredAttempts(now: Date) {
  const expiry = new Date(now.getTime() - expirationMs);
  await Application.updateMany(
    { status: 'preparing', updatedAt: { $lte: expiry } },
    transition('action_required', 'Preparation was interrupted. You can retry from this application.'),
  );
  await Application.updateMany(
    { status: 'submitting', updatedAt: { $lte: expiry } },
    transition('unconfirmed', 'Submission was interrupted. Check the employer portal or email before retrying.'),
  );
}

/** Claim a persistent queue item. Persist the submission boundary before invoking the employer form. */
export async function processNextApplication(submit = submitHostedApplication): Promise<boolean> {
  if (!canAutomate()) return false;
  await recoverExpiredAttempts(new Date());
  const lease = randomUUID();
  const record = await Application.findOneAndUpdate(
    { status: 'queued' },
    { $set: { status: 'preparing', lease }, $push: { timeline: history('preparing', 'Preparing the employer form and approved attachments.') } },
    { sort: { updatedAt: 1 }, new: true },
  ).lean();
  if (!record) return false;

  const ownerId = record.ownerId.toString();
  const jobId = record.jobId.toString();
  const ownAttempt: FilterQuery<ApplicationRecord> = { _id: record._id, lease };
  const preparing = { ...ownAttempt, status: 'preparing' };
  let submitting = false;
  try {
    const job = await requireJob(ownerId, jobId);
    const { target } = details(job);
    if (!target || target.key !== record.targetKey || job.isClosed) {
      throw new ApplicationError('The job closed or its application URL changed.', 409);
    }

    const resumeId = record.resumeId?.toString();
    const letterId = record.coverLetterId?.toString();
    const [resume, letter, persona] = await Promise.all([
      resumeId && approvedDocument(ownerId, jobId, resumeId, 'resume'),
      letterId && approvedDocument(ownerId, jobId, letterId, 'cover-letter'),
      Persona.findOne({ ownerId }).lean(),
    ]);
    if (!resume || (letterId && !letter)) throw new ApplicationError('An approved attachment is no longer available.', 409);
    const basics = (resume.canonicalContent as CanonicalResume).basics;
    const name = (persona?.fullName || basics.name || '').trim();
    const [firstName, ...last] = name.split(/\s+/);
    const email = persona?.email || basics.email || '';
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
      throw new ApplicationError('Add your full name and email to the persona or approved resume.', 400);
    }
    const answers = new Map([
      ...Object.entries(persona?.eligibilityAnswers ?? {}),
      ...(persona?.qaBank ?? []).map(({ question, answer }) => [question, answer]),
    ].filter((pair): pair is [string, string] => pair.every(value => typeof value === 'string'))
      .map(([question, answer]) => [normalizedLabel(question), answer]));

    const result = await submit({
      target,
      profile: {
        name, firstName, lastName: last.join(' '), email,
        phone: persona?.phone || basics.phone || undefined,
        location: basics.location || undefined,
        linkedin: publicUrl(basics.linkedin ?? undefined)?.href,
        github: publicUrl(basics.github ?? undefined)?.href,
        website: publicUrl(basics.website ?? undefined)?.href,
      },
      answers,
      resume: await pdf(ownerId, resume._id.toString()),
      coverLetter: letter && typeof letter !== 'string' ? await pdf(ownerId, letter._id.toString()) : undefined,
      prepareCoverLetter: record.generateCoverLetter ? async () => {
        const draft = await generateCoverLetterDraft({ ownerId, resumeId: resume._id.toString(), jobId, length: 'standard' });
        if (!await Application.exists(preparing)) throw new ApplicationError('This attempt is no longer active.', 409);
        await approveGeneratedDocument(ownerId, draft.generatedDocumentId);
        await Application.updateOne(preparing, {
          $set: { coverLetterId: draft.generatedDocumentId },
          $push: { timeline: history('preparing', 'Generated a cover letter because the employer requires it.') },
        });
        return pdf(ownerId, draft.generatedDocumentId);
      } : undefined,
    }, async () => {
      const changed = await Application.updateOne(preparing, {
        $set: { status: 'submitting' },
        $push: { timeline: history('submitting', 'Submitting the application to the employer.') },
      });
      submitting = changed.modifiedCount === 1;
      return submitting;
    });

    if (result.status === 'applied' && !submitting) throw new Error('Missing submission authorization');
    await Application.updateOne(ownAttempt, transition(result.status, result.message));
  } catch (error) {
    const detail = error instanceof ApplicationError ? error.message
      : error instanceof Error && error.message.startsWith('Chromium is required') ? error.message
      : 'Could not prepare the employer form or documents. Open the posting to continue.';
    await Application.updateOne(ownAttempt, submitting
      ? transition('unconfirmed', 'Submission could not be confirmed. Check the employer portal or email before retrying.')
      : transition('action_required', detail),
    );
  }
  return true;
}

export function startApplicationWorker(): () => void {
  if (!canAutomate()) return () => {};
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await processNextApplication();
    } catch {
      // Persisted queue items are picked up on the next successful database connection.
      console.warn('[applications] Could not process application queue.');
    } finally {
      busy = false;
    }
  }, 3_000);
  timer.unref();
  return () => clearInterval(timer);
}
