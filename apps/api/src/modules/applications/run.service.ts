import { Types } from 'mongoose';
import { activePlan } from '../ai/chatgpt/inference';
import { FccError } from '../ai/fccClient';
import { getEnv } from '../../config/env';
import {
  usesPlanFirst, ApplicationRunActionSchema, KeywordSuggestionSchema, StartApplicationRunSchema, groupResumeSkills, matchTarget, resumeQuality,
  scanAutoResume, resumeContributionKey, type CanonicalResume, type DraftMetrics, type MatchBreakdown,
  type ApplicationRunView, type ApplicationRunSummary, type ApplicationView,
} from '@jobnavigator/shared';
import { getJob, type JobView } from '../jobs/job.service';
import { resumeChanges } from '../resumes/tailor/resumeChanges';
import { editable } from '../resumes/tailor/improveMatch';
import { fieldLabel } from '../resumes/autopilot/activity';
import { validateResume } from '../resumes/resumeValidation';
import { applicationFormUrl } from './application-form';
import { Application } from './application.model';
import { ApplicationError, applicationDestination, destinationKey, getApplicationWorkspace } from './application.service';
import { ApplicationRun, type RunRecord, type RunWork } from './run.model';
import { editResume, loadInputs, normalizeReviewEducation, packageDigest, preparedAnswers, previewResume } from './run.package';
import { keywordTargets, suggestKeywords, undoKeywords, withKeywords } from './run.keywords';
import { draftMatch, eligibilityChecks, keywordCoverage, suggestedTerms } from './run.coverage';

function summary(run: RunRecord): ApplicationRunSummary {
  const { title, company, resumeId, assisted, destination, revision, step, status, message } = run;
  return { id: run._id.toString(), jobId: run.jobId.toString(), title, company, resumeId, assisted,
    destination, revision, step, status, message, fcc: run.fcc, updatedAt: run.updatedAt.toISOString() };
}

function metrics(work: RunWork, resume: CanonicalResume, match: MatchBreakdown): DraftMetrics {
  const terms = match.keywords.filter(group => group.category !== 'preferred');
  const warnings = scanAutoResume(resume, work.optimizer.progress.terms);
  const lines = [...resume.experience, ...resume.projects].flatMap(entry => entry.highlights)
    .map(resumeContributionKey).filter(Boolean);
  return {
    coverage: keywordCoverage(work, resume).percent,
    relevance: terms.length ? Math.round(100 * terms.filter(group => group.applied).length / terms.length) : null,
    duplicates: lines.length - new Set(lines).size,
    wording: warnings.filter(issue => issue.level === 'review').length,
    formatting: warnings.filter(issue => issue.level === 'error').length,
  };
}

function view(run: RunRecord): ApplicationRunView {
  const result: ApplicationRunView = { ...summary(run), events: run.events.map(e => ({
    at: e.at.toISOString(), message: e.message,
  })) };
  const work = run.work;
  if (!work) return result;
  const { optimizer, draft, resume, letter, approval } = work;
  result.sourceName = work.sourceName;
  result.original = work.original;
  result.tailored = draftMatch(work);
  result.quality = resumeQuality(draft);
  result.coverage = keywordCoverage(work);
  result.eligibility = eligibilityChecks(optimizer.description);
  result.optimizerMessage = optimizer.progress.message;
  result.agents = work.agents;
  if (work.agents) {
    if (work.agents.models.keywords) result.skillGroups = groupResumeSkills(draft.skills);
    result.optimizerMessage = undefined;
  } else if (work.comparison) {
    const { fallback } = work.comparison;
    result.optimizerMessage = fallback === 'writer' ? 'Reference writer unavailable. Review the draft and add skills manually.'
      : fallback === 'reviewer' ? 'Comparison unavailable. The reference was kept separate. You can add skills manually.'
      : fallback === 'revision' ? 'The focused revision was unavailable. Kept the first comparison.'
      : run.status === 'review' && run.step === 'review' ? 'Comparison complete. Check all skills and statements before export.'
      : undefined;
  } else if (work.additions?.length || result.tailored.score !== optimizer.progress.score) {
    const score = result.tailored.score;
    result.optimizerMessage = score === null ? 'No scorable core requirements.' : score >= matchTarget
      ? 'Draft reached the ' + matchTarget + '% match target. Review the wording before export.'
      : 'Draft updated. ' + (matchTarget - score) + ' percentage points below the ' + matchTarget + '% target.';
  }
  if (run.status === 'review' && resume) {
    result.metrics = { original: metrics(work, optimizer.baseline, work.original),
      draft: metrics(work, draft, result.tailored) };
    result.review = {
      resumeHtml: resume.html, letterHtml: letter?.html, questions: work.questions, additional: work.additional,
      skills: draft.skills.map(skill => skill.name),
      wording: [...editable(draft)].filter(([id]) => id !== 'summary')
        .map(([id, field]) => ({ id, text: field.text, label: fieldLabel(id) })),
      summary: draft.basics.summary ?? '', contact: { name: draft.basics.name, email: draft.basics.email, phone: draft.basics.phone },
      useOriginal: work.useOriginal,
      keywordTargets: keywordTargets(draft),
      comparison: work.comparison, suggestedTerms: suggestedTerms(work),
      additions: work.additions?.map(({ terms, target, sentence, confirmedAt, revision }) =>
        ({ terms, target, sentence, confirmedAt, revision })),
      changes: resumeChanges(optimizer.baseline, draft), warnings: validateResume(draft).warnings,
    };
  }
  if (run.status === 'ready' && approval && resume) {
    result.files = { resume: resume.id, letter: approval.includeLetter ? letter?.id : undefined, format: approval.format };
  }
  return result;
}

export function runTarget(job: JobView) {
  const { url, targetKey } = applicationDestination(job);
  return { title: job.title, company: job.companyName ?? '', destination: url ?? '',
    assisted: Boolean(applicationFormUrl(url)), target: targetKey ?? 'job:' + job.id };
}

export function hasOutcome(record?: ApplicationView) {
  return !!record && !['saved', 'preparing', 'ready_for_review'].includes(record.status);
}

export async function checkApplication(ownerId: string, job: JobView) {
  if (job.isClosed || job.descriptionStatus === 'closed') throw new ApplicationError('This posting is closed.', 409);
  const { application } = await getApplicationWorkspace(ownerId, job.id);
  if (hasOutcome(application)) throw new ApplicationError('An outcome or submission attempt is already recorded. Check Applications.', 409);
  const { targetKey } = applicationDestination(job);
  if (targetKey) {
    const others = await Application.find({ ownerId, jobId: { $ne: job.id },
      $or: [{ targetKey }, { targetKey: { $exists: false }, url: { $exists: true } }],
    }).select('url targetKey').lean();
    if (others.some(item => (item.targetKey ?? destinationKey(item.url)) === targetKey)) {
      throw new ApplicationError('This destination is already tracked under another listing. Open Applications.', 409);
    }
  }
  return application;
}

export async function listApplicationRuns(ownerId: string) {
  const runs = await ApplicationRun.find({ ownerId, active: true, status: { $ne: 'ready' } })
    .select('-work -events').sort({ updatedAt: -1 }).lean();
  return runs.map(summary);
}

async function ownedRun(ownerId: string, id: string) {
  const run = Types.ObjectId.isValid(id) && await ApplicationRun.findOne({ ownerId, _id: id }).lean();
  if (!run) throw new ApplicationError('Application run not found.', 404);
  if (run.status === 'review' && run.work) await normalizeReviewEducation(ownerId, run.work);
  return run;
}

export async function getApplicationRun(ownerId: string, id: string) {
  return view(await ownedRun(ownerId, id));
}

export async function startApplicationRun(ownerId: string, input: unknown) {
  const parsed = StartApplicationRunSchema.safeParse(input);
  if (!parsed.success) throw new ApplicationError('Select a posting and base resume.', 400);
  const { jobId, resumeId, fcc } = parsed.data;
  if (fcc && !getEnv().FCC_PROXY_ENABLED) {
    const plan = await activePlan(ownerId).catch(error => {
      if (error instanceof FccError) throw new ApplicationError(error.message, 400);
      throw error;
    });
    if (!usesPlanFirst(plan?.profile.options)) {
      throw new ApplicationError('Enable ChatGPT first in Settings or set FCC_PROXY_ENABLED=true in .env.local and restart the API and worker.', 400);
    }
  }
  const job = await getJob(ownerId, jobId);
  if (!job) throw new ApplicationError('Job not found.', 404);
  const target = runTarget(job);
  const find = () => ApplicationRun.findOne({ ownerId, active: true, $or: [{ jobId }, { target: target.target }] }).lean();
  const reopen = (run: RunRecord) => {
    if (!!run.fcc !== !!fcc && run.status !== 'ready') {
      throw new ApplicationError('This posting already has a package in progress. Open Applications to finish or cancel it before switching between FCC and local preparation.', 409);
    }
    if (run.resumeId !== resumeId && run.status !== 'ready') {
      throw new ApplicationError('Another resume is in progress for this posting. Open Applications to finish or cancel it first.', 409);
    }
    return view(run);
  };
  await ApplicationRun.init();
  const current = await find();
  if (current) {
    if (current.status === 'review' && current.work) await normalizeReviewEducation(ownerId, current.work);
    if (current.status !== 'ready' || current.jobId.toString() !== jobId) return reopen(current);
    const { application, documents } = await getApplicationWorkspace(ownerId, jobId);
    if (hasOutcome(application) || job.isClosed) return reopen(current);
    const available = documents.some(doc => doc.id === current.work?.resume?.id) &&
      (!current.work?.approval?.includeLetter || documents.some(doc => doc.id === current.work?.letter?.id));
    if (!!current.fcc === !!fcc && current.resumeId === resumeId && available && current.work?.inputHash === (await loadInputs(ownerId, job, resumeId)).inputHash) {
      return reopen(current);
    }
    // Leave the previous approved files attached until the replacement is reviewed.
    await ApplicationRun.updateOne({ _id: current._id, ownerId, status: 'ready' }, { $set: { active: false } });
  }
  await checkApplication(ownerId, job);
  const message = 'Queued for the local application worker.';
  try {
    const created = await ApplicationRun.create({ ownerId, jobId, resumeId, fcc, ...target, message, events: [{ at: new Date(), message }] });
    return view(created.toObject());
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const existing = await find();
    if (!existing) throw error;
    return reopen(existing);
  }
}

export const stale = () => new ApplicationError('The application changed. Reload to see the latest revision.', 409);

export async function previewApplicationKeywords(ownerId: string, id: string, input: unknown) {
  const parsed = KeywordSuggestionSchema.safeParse(input);
  if (!parsed.success) throw new ApplicationError('Select up to eight keywords and a resume section.', 400);
  const run = await ownedRun(ownerId, id);
  if (run.status !== 'review' || !run.work?.resume || run.revision !== parsed.data.revision) throw stale();
  return suggestKeywords(ownerId, run.work, parsed.data);
}

// Every user action and worker write competes on the same revision. A former worker cannot
// commit after its lease is reclaimed, even if its model request finishes successfully.
export async function checkpoint(run: RunRecord, changes: Partial<RunRecord>, message: string, worker = false) {
  const { work, ...fields } = changes;
  if (work?.agents && fields.step === 'letter') {
    delete work.agents.models.letter;
    delete work.agents.letterCheck;
    if (work.agents.fallbacks) delete work.agents.fallbacks.letter;
  }
  const clearWork = 'work' in changes && !work;
  const saved = await ApplicationRun.findOneAndUpdate({
    ownerId: run.ownerId, _id: run._id, revision: run.revision, status: run.status,
    ...(worker && { lease: run.lease, leaseUntil: { $gt: new Date() } }),
  }, {
    $set: { retries: 0, dueAt: new Date(), ...fields, ...(work && { work }), message },
    $inc: { revision: 1 }, $unset: { lease: '', leaseUntil: '', ...(clearWork && { work: '' }) },
    $push: { events: { $each: [{ at: new Date(), message }], $slice: -60 } },
  }, { new: true }).lean();
  if (!saved) throw stale();
  return saved;
}

export async function controlApplicationRun(ownerId: string, id: string, input: unknown) {
  const parsed = ApplicationRunActionSchema.safeParse(input);
  if (!parsed.success) throw new ApplicationError('Check the action and answers for this package.', 400);
  const action = parsed.data;
  const run = await ownedRun(ownerId, id);
  if (action.revision !== run.revision) throw stale();
  const save = async (changes: Partial<RunRecord>, message: string) => view(await checkpoint(run, changes, message));
  const { status, work } = run;
  if (action.action === 'cancel' && !['cancelled', 'finalizing', 'ready'].includes(status)) {
    return save({ active: false, status: 'cancelled', work: undefined }, 'Preparation cancelled.');
  }
  if (action.action === 'pause' && status === 'running') return save({ status: 'paused' }, 'Preparation paused.');
  if ((action.action === 'resume' && status === 'paused') ||
    (action.action === 'retry' && ['needs_input', 'failed'].includes(status))) {
    return save({ status: run.step === 'export' ? 'finalizing' : 'running' }, 'Continuing from the last saved step.');
  }
  if (action.action === 'skipLetter' && run.step === 'letter' && status === 'failed' && work?.resume) {
    return save({ status: 'review', step: 'review' }, 'Review your resume and answers without a cover letter.');
  }
  if (!work?.resume || status !== 'review' || !('answers' in action)) throw stale();
  if (action.answers.length !== work.questions.length) throw stale();
  work.questions.forEach((entry, i) => { entry.answer = action.answers[i]; });
  work.additional = action.additional;
  if (preparedAnswers(work).length > 8000) throw new ApplicationError('Shorten your answers to 8,000 characters in total.', 400);
  if (run.step === 'confirm' && action.action !== 'addKeywords' && action.action !== 'skipSuggestions') throw stale();
  if (action.action === 'compare' || action.action === 'skipSuggestions') {
    if (action.action === 'skipSuggestions') {
      if (run.step !== 'confirm' || !work.comparison) throw stale();
      work.comparison.skipped = suggestedTerms(work);
      return save({ work, status: 'running', step: 'letter' }, 'Skipped the remaining suggestions. Preparing your package.');
    }
    if (work.agents || (work.comparison && !work.comparison.fallback)) throw stale();
    const job = await getJob(ownerId, run.jobId.toString());
    if (!job) throw new ApplicationError('This posting was removed.', 409);
    const inputs = await loadInputs(ownerId, job, run.resumeId);
    if (inputs.inputHash !== work.inputHash) {
      return save({ work: undefined, status: 'running', step: 'check' }, 'Posting or source changed. Preparing a new review.');
    }
    work.comparison = { passes: [], skipped: work.comparison?.skipped ?? [] };
    delete work.focus;
    delete work.letter;
    delete work.approval;
    return save({ work, status: 'running', step: 'reference' }, 'Writing an illustrative resume for comparison.');
  }
  if (action.action === 'addKeywords' || action.action === 'undoKeywords') {
    if (action.action === 'undoKeywords') {
      undoKeywords(work);
    } else {
      const { draft, change } = withKeywords(work, action);
      if (run.step === 'confirm' && work.comparison) {
        work.comparison.skipped = suggestedTerms(work).filter(term => !change.terms.includes(term));
      }
      work.draft = draft;
      (work.additions ??= []).push({ ...change, confirmedAt: new Date().toISOString(), revision: run.revision });
    }
    delete work.letter;
    delete work.approval;
    await previewResume(ownerId, work);
    const message = action.action === 'addKeywords' ? 'Added your selected skills.' : 'Undid the last keyword addition.';
    return save({ work, status: 'running', step: 'letter' }, message + ' Updating the application package.');
  }
  if (action.action === 'regenerate') {
    if (!work.agents || run.step !== 'review') throw stale();
    if (work.additions?.some(item => action.section === 'skills' || item.target.startsWith(action.section))) {
      throw new ApplicationError('Undo manual keyword additions to this section before regenerating it.', 400);
    }
    if (action.section !== 'skills' && ![...editable(work.draft).keys()].some(id => id.startsWith(action.section))) {
      throw new ApplicationError('There are no entries to rewrite in this section.', 400);
    }
    // Keep the reviewed snapshot intact until the replacement is ready.
    work.regenerate = action.section;
    delete work.approval;
    return save({ work, status: 'running', step: action.section === 'skills' ? 'keywords' : 'write' },
      'Regenerating ' + action.section + ' and refreshing the cover letter.');
  }
  if (action.action === 'edit') {
    if (editResume(work, action.useOriginal, action.summary, action)) {
      await previewResume(ownerId, work);
      return save({ work, status: 'running', step: 'letter' }, 'Resume updated. Preparing a new letter for this version.');
    }
    return save({ work }, 'Answers saved. The document versions are unchanged.');
  }
  if (action.action !== 'approve') throw stale();
  if (work.questions.some(q => !q.answer)) throw new ApplicationError('Complete the unanswered questions before approving.', 400);
  if (action.includeLetter && !work.letter) throw stale();
  work.approval = { at: new Date().toISOString(), revision: run.revision, format: action.format,
    includeLetter: action.includeLetter, digest: packageDigest(run, work, action.format, action.includeLetter) };
  return save({ work, status: 'finalizing', step: 'export' }, 'Package approved. Checking the selected versions before export.');
}
