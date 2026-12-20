import { randomUUID } from 'node:crypto';
import { jobMatchVersion, normalizeResumeEducation } from '@jobnavigator/shared';
import { getJob, refreshLinkedInJobDescription } from '../jobs/job.service';
import { prepareRun, applyRound, editRequest } from '../resumes/autopilot/optimizer';
import { askOllama, ollamaConfig } from '../resumes/autopilot/service';
import { postingMatch } from '../resumes/baseMatch';
import { ApplicationError, saveApplicationDraft } from './application.service';
import { ApplicationRun, type RunRecord, type RunWork } from './run.model';
import { checkApplication, checkpoint, runTarget, stale } from './run.service';
import { compareReference, writeReference } from './run.comparison';
import { baseSupport, keywordCoverage, omittedSkills, suggestedTerms } from './run.coverage';
import { exportPackage, loadInputs, omitLetter, postingQuestions, preparedAnswers, prepareLetter, previewResume,
  restoreAnswers, templatesCurrent } from './run.package';

const leaseMs = 90_000;
export async function claimApplicationStep() {
  const now = new Date();
  return ApplicationRun.findOneAndUpdate({
    status: { $in: ['running', 'finalizing'] }, dueAt: { $lte: now },
    $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
  }, { $set: { lease: randomUUID(), leaseUntil: new Date(Date.now() + leaseMs) } },
  { sort: { dueAt: 1 }, new: true, timestamps: false }).lean();
}

async function advance(run: RunRecord, signal: AbortSignal, renew: () => Promise<void>) {
  const owner = run.ownerId.toString();
  const jobId = run.jobId.toString();
  const save = (changes: Partial<RunRecord>, message: string) => checkpoint(run, changes, message, true);
  const finishResume = async (work: RunWork) => {
    await previewResume(owner, work);
    const coverage = keywordCoverage(work);
    if (work.comparison && (coverage.needed || coverage.requiredMissing.length) && suggestedTerms(work).length) {
      return save({ work, step: 'confirm', status: 'review' }, 'Choose any additional skills you’ve used, or skip to the final review.');
    }
    if (omitLetter(work.optimizer.description)) {
      return save({ work, step: 'review', status: 'review' }, 'The posting asks applicants to omit a cover letter.');
    }
    return save({ work, step: 'letter' }, 'Checked the resume. Drafting your cover letter.');
  };
  const next = async (work: RunWork) => {
    if (work.optimizer.progress.status === 'running') {
      const round = work.optimizer.progress.history.length + 1;
      return save({ work, step: 'optimize' }, 'Reviewing ' + work.optimizer.progress.section + ' with Ollama · round ' + round + '.');
    }
    return finishResume(work);
  };

  if (run.step === 'check') {
    let job = await getJob(owner, jobId);
    if (job && !job.isClosed && job.descriptionStatus !== 'complete') {
      job = await refreshLinkedInJobDescription(owner, jobId).catch(() => job);
    }
    if (!job) throw new ApplicationError('This posting was removed.', 409);
    const existing = await checkApplication(owner, job);
    const target = runTarget(job);
    const description = job.description?.trim();
    if (!description || job.descriptionStatus !== 'complete') {
      return save({ ...target, status: 'needs_input' }, 'Add the complete description in Jobs and retry preparation.');
    }
    if (target.target !== run.target || target.destination !== run.destination || target.title !== run.title || target.company !== run.company) {
      return save(target, 'The posting changed. Checking the new destination.');
    }
    const { base, hints, sourceId, inputHash } = await loadInputs(owner, job, run.resumeId);
    const original = postingMatch(base, job);
    if (!original) throw new ApplicationError('The job description cannot be used.', 400);
    const baseline = { ...base.resume, education: normalizeResumeEducation(base.resume.education) };
    const { run: optimizer, draft } = prepareRun(randomUUID(), baseline, description, hints);
    const work: RunWork = { optimizer, best: draft, draft, useOriginal: false, original, comparison: { passes: [] },
      sourceId, sourceName: base.sourceName, inputHash, scoreVersion: jobMatchVersion,
      ...restoreAnswers(postingQuestions(description, base.resume), existing?.answers),
      applicationUpdatedAt: existing?.updatedAt };
    work.supportedTerms = baseSupport(work, base.originalText);
    return save({ work, step: 'reference' }, 'Writing an illustrative resume using the posting and your role titles.');
  }

  const work = run.work!;
  const job = await getJob(owner, jobId);
  if (!job) throw new ApplicationError('This posting was removed.', 409);
  const existing = await checkApplication(owner, job);
  const ready = () => save({ status: 'ready', step: 'handoff' }, 'Files saved. Finish on the employer site and confirm the outcome.');
  if (run.step === 'export' && work.approval && existing?.resumeId === work.resume?.id &&
    existing?.coverLetterId === (work.approval.includeLetter ? work.letter?.id : undefined) &&
    existing?.answers === preparedAnswers(work)) return ready();

  const { inputHash, base } = await loadInputs(owner, job, run.resumeId);
  if (work.inputHash !== inputHash) {
    return save({ work: undefined, status: 'running', step: 'check' }, 'Posting or source changed. Preparing a new review.');
  }

  if (run.step === 'reference') {
    const comparison = work.comparison!;
    const reference = await writeReference(owner, work, signal).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
    if (!reference) {
      comparison.fallback = work.focus?.length ? 'revision' : 'writer';
      if (work.focus?.length || work.resume) return finishResume(work);
      return next(work);
    }
    comparison.passes.push({ reference });
    return save({ work, step: 'compare' }, 'Checking each proposed change against the selected resume.');
  }
  if (run.step === 'compare') {
    const comparison = work.comparison!;
    const pass = comparison.passes[comparison.passes.length - 1];
    const reviewed = await compareReference(owner, work, pass.reference, base.originalText, signal).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
    if (!reviewed) {
      comparison.fallback = work.focus?.length ? 'revision' : 'reviewer';
      return finishResume(work);
    }
    pass.findings = reviewed.findings;
    work.draft = reviewed.draft;
    if (!work.additions?.length && !work.useOriginal) work.best = work.draft;
    const restored = reviewed.findings.filter(f => f.decision === 'skill').map(f => f.applied!);
    work.supportedTerms = [...new Set([...(work.supportedTerms ?? baseSupport(work, base.originalText)), ...restored])];
    const coverage = keywordCoverage(work);
    if (comparison.passes.length === 1 && (coverage.needed || coverage.requiredMissing.length)) {
      const focus = omittedSkills(work, base.originalText);
      if (focus.length) {
        work.focus = focus;
        return save({ work, step: 'reference' }, 'Checking overlooked skills from your upload in one focused revision.');
      }
    }
    return finishResume(work);
  }
  if (run.step === 'optimize') {
    const request = editRequest(work.optimizer, work.best);
    const result = await askOllama(request, await ollamaConfig(owner), signal).catch(error => {
      signal.throwIfAborted();
      if (!work.comparison) throw error;
      return undefined;
    });
    if (!result) return finishResume(work);
    work.best = applyRound(work.optimizer, work.best, request, result);
    work.draft = work.best;
    return next(work);
  }
  if (run.step === 'letter') {
    if (!omitLetter(work.optimizer.description)) await prepareLetter(owner, jobId, work);
    return save({ work, step: 'review', status: 'review' }, 'Review your package and complete any missing answers.');
  }
  if (run.step !== 'export' || !work.approval || !work.resume) throw stale();
  if (existing?.updatedAt !== (work.applicationUpdatedAt ?? undefined)) {
    delete work.approval;
    work.applicationUpdatedAt = existing?.updatedAt;
    Object.assign(work, restoreAnswers(work.questions, existing?.answers));
    return save({ work, step: 'review', status: 'review' }, 'The saved application changed. Review the latest answers and approve again.');
  }
  if (!await templatesCurrent(owner, work)) {
    delete work.approval;
    delete work.letter;
    await previewResume(owner, work);
    return save({ work, step: 'letter', status: 'running' }, 'A template changed. Updating the previews for a new review.');
  }
  await exportPackage(run, work, renew);
  await renew();
  await saveApplicationDraft(owner, jobId, {
    status: 'ready_for_review', resumeId: work.resume.id, coverLetterId: work.approval.includeLetter ? work.letter!.id : null,
    notes: existing?.notes ?? '', answers: preparedAnswers(work),
  }, { destination: run.destination || undefined, updatedAt: work.applicationUpdatedAt ?? undefined });
  return ready();
}

export async function processApplicationStep() {
  const run = await claimApplicationStep();
  if (!run) return false;
  const abort = new AbortController();
  const renew = async () => {
    const updated = await ApplicationRun.updateOne({
      _id: run._id, ownerId: run.ownerId, revision: run.revision, lease: run.lease, leaseUntil: { $gt: new Date() },
    }, { $set: { leaseUntil: new Date(Date.now() + leaseMs) } }, { timestamps: false });
    if (!updated.matchedCount) throw stale();
  };
  const timer = setInterval(() => { void renew().catch(() => abort.abort()); }, leaseMs / 3);
  try {
    await advance(run, abort.signal, renew);
  } catch (error) {
    const blocked = error instanceof ApplicationError && error.statusCode === 409 || (error as { code?: number }).code === 11000;
    const invalid = error instanceof ApplicationError || (error instanceof Error && /Original upload unavailable|Resume text is unavailable/.test(error.message));
    const retry = !blocked && !invalid && run.retries < 2;
    const message = error instanceof ApplicationError ? error.message
      : blocked ? 'Another application already uses this destination.'
      : invalid ? 'Upload a readable resume and restart preparation.'
      : retry ? 'Step interrupted. Retrying from the last checkpoint.'
      : run.step === 'export' ? 'Export failed. Check your local export tools and retry.'
      : 'Could not complete this step. Check Ollama and the selected resume, then retry.';
    try {
      await checkpoint(run, retry
        ? { retries: run.retries + 1, dueAt: new Date(Date.now() + 5000 * (run.retries + 1)) }
        : { status: blocked ? 'blocked' : 'failed', active: !blocked }, message, true);
    } catch (conflict) {
      if (!(conflict instanceof ApplicationError && conflict.statusCode === 409)) throw conflict;
    }
  } finally {
    clearInterval(timer);
  }
  return true;
}
