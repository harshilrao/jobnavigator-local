import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { containsJobKeyword, findJobKeywords, jobMatchVersion, normalizeResumeEducation, type CanonicalResume } from '@jobnavigator/shared';
import { currentDerivedFields } from '../jobs/job-description';
import type { JobView } from '../jobs/job.service';
import { jobRankingBase } from '../resumes/tailor/resumeTailor.service';
import { editable } from '../resumes/tailor/improveMatch';
import { composeApplicationLetter } from '../resumes/tailor/coverLetterGenerate.service';
import { GeneratedDocument } from '../resumes/resume.model';
import { approveGeneratedDocument, buildHtml, exportGeneratedDocument, getCoverLetterTemplate,
  getDefaultResumeTemplate, getResumeTemplate } from '../resumes/resume.service';
import { validateResume } from '../resumes/resumeValidation';
import { ApplicationError, applicationDestination } from './application.service';
import type { RunRecord, RunWork } from './run.model';
import { suggestedTerms, supportedInDraft, termsFor } from './run.coverage';

function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export async function loadInputs(owner: string, job: JobView, resumeId: string) {
  const base = await jobRankingBase(owner, resumeId);
  if (!base?.sourceId) throw new ApplicationError('Choose a readable resume with a name and experience or skills.', 400);
  const hints = currentDerivedFields(job).derivedSkills;
  return { base, hints, sourceId: base.sourceId, inputHash: digest([
    jobMatchVersion, job.id, job.title, job.companyName, job.description, job.descriptionStatus,
    applicationDestination(job).url, hints, base.sourceId, base.resume, base.originalText,
  ]) };
}

// Return a verbatim example only for an explicit skill question. No inferred tenure or personal answers.
function workExample(question: string, resume: CanonicalResume) {
  if (!/^(?:describe|tell us about|what is|do you have) (?:your )?(?:relevant )?experience (?:using|with|in)\b/i.test(question)
    || /\b(?:years?|months?|authori[sz]\w*|sponsor\w*|salary|pay|compensation|consent|eligible|clearance|visa|citizen\w*)\b/i.test(question)) return '';
  const terms = findJobKeywords(question, resume.skills.map(skill => skill.name));
  if (!terms.length) return '';
  return [...resume.experience, ...resume.projects].flatMap(entry => [entry.description, ...entry.highlights])
    .find(line => line.length <= 1000 && terms.every(term => containsJobKeyword(line, term, true))) ?? '';
}

export function postingQuestions(description: string, resume: CanonicalResume) {
  const { basics } = resume;
  const questions = new Set<string>();
  const contacts: Record<string, string | null | undefined> = {
    'full name': basics.name, email: basics.email, 'email address': basics.email,
    'phone number': basics.phone, 'telephone number': basics.phone, 'linkedin url': basics.linkedin,
  };
  let screening = false;
  for (const line of description.split(/\r?\n/)) {
    const heading = /^(?:application|screening|employer) questions?(?:\(s\))?\s*:?\s*/i;
    if (heading.test(line.trim())) screening = true;
    else if (/^[A-Za-z ]+:$/.test(line.trim())) screening = false;
    const text = line.trim().replace(heading, '').replace(/^(?:[-•*]|\d+[.)])\s*/, '');
    for (const sentence of text.split(/(?<=[?!.])\s+/)) {
      const q = sentence.trim();
      if (!q.endsWith('?') || q.length > 500) continue;
      if (screening || /^(?:are you (?:legally|authorized|authorised|eligible|willing|able)|do you (?:require|have|need)|will you (?:need|require)|how many years|what (?:is|are) your)\b/i.test(q)) {
        questions.add(q);
      }
    }
    if (screening && /^(?:describe|explain|please provide|tell us)\b/i.test(text) && !text.includes('?')) questions.add(text.slice(0, 500));
    if (questions.size >= 30) break;
  }
  return [...questions].slice(0, 30).map(question => {
    const field = question.toLowerCase().replace(/^what is your /, '').replace(/\?$/, '').trim();
    return { question, answer: Object.hasOwn(contacts, field) ? contacts[field] ?? '' : workExample(question, resume) };
  });
}

export const omitLetter = (description: string) =>
  /\b(?:do not (?:send|include|attach|submit) (?:a )?cover letter|no cover letters? (?:please|accepted))\b/i.test(description);

export function preparedAnswers(work: RunWork) {
  return [...work.questions.map(({ question, answer }) => question + '\n' + answer), work.additional]
    .filter(Boolean).join('\n\n');
}

export function restoreAnswers(questions: RunWork['questions'], saved = '') {
  let additional = saved;
  for (const entry of questions) {
    const prefix = entry.question + '\n';
    if (!additional.startsWith(prefix)) continue;
    const [answer, ...rest] = additional.slice(prefix.length).split('\n\n');
    entry.answer = answer;
    additional = rest.join('\n\n');
  }
  return { questions, additional };
}

export function packageDigest(run: RunRecord, work: RunWork, format: string, includeLetter: boolean) {
  return digest([run.ownerId, run.jobId, run.destination, work.inputHash, work.applicationUpdatedAt,
    work.resume, work.draft, includeLetter ? work.letter : null, work.questions, work.additional, format]);
}

function validate(work: RunWork) {
  const { critical } = validateResume(work.draft);
  if (critical.length) throw new ApplicationError(critical.join(' '), 400);
}

export function editResume(work: RunWork, useOriginal: boolean, summary: string,
  { removeSkills = [], wording = [] }: { removeSkills?: number[]; wording?: { id: string; text: string }[] } = {}) {
  const switching = useOriginal !== work.useOriginal;
  const editing = !!(removeSkills.length || wording.length);
  if (!switching && !editing && summary === (work.draft.basics.summary ?? '')) return false;
  if (switching && editing) throw new ApplicationError('Save your edits before switching drafts.', 400);
  if (switching && work.additions?.length) throw new ApplicationError('Undo your keyword additions before switching drafts.', 400);
  const next = structuredClone(switching ? (useOriginal ? work.optimizer.baseline : work.best) : work.draft);
  if (!switching) next.basics.summary = summary;
  if (editing) {
    const fields = editable(next);
    for (const { id, text } of wording) {
      const field = fields.get(id);
      if (!field || id === 'summary') throw new ApplicationError('Refresh the draft before editing that field.', 409);
      field.set(text);
      fields.delete(id);
    }
    for (const entry of [...next.experience, ...next.projects]) {
      entry.highlights = entry.highlights.filter(line => line.trim());
    }
    const removed = new Set(removeSkills);
    next.skills = next.skills.filter((_, index) => !removed.has(index));
  }
  work.useOriginal = useOriginal;
  if (digest(work.draft) === digest(next)) return false;
  work.draft = next;
  validate(work);
  delete work.letter;
  delete work.resume;
  return true;
}

// Reviews prepared by earlier versions contain cached preview HTML. Refresh it in
// memory and normalize both sides of the integrity check before any later export.
export async function normalizeReviewEducation(ownerId: string, work: RunWork) {
  const before = work.draft.education;
  for (const resume of [work.optimizer.baseline, work.best, work.draft]) {
    // MongoDB persists undefined fields inside Mixed snapshots as null. Use that
    // representation before approval too, so an optional field cannot change the digest.
    resume.education = normalizeResumeEducation(resume.education)
      .map(entry => ({ ...entry, fieldOfStudy: entry.fieldOfStudy ?? null }));
  }
  if (work.resume && (before.length !== work.draft.education.length ||
    before.some((row, i) => row.institution !== work.draft.education[i]?.institution))) {
    const template = await getResumeTemplate(ownerId, work.resume.templateId);
    if (template) work.resume.html = buildHtml(template, work.draft);
  }
}

export async function previewResume(ownerId: string, work: RunWork) {
  validate(work);
  const template = await getDefaultResumeTemplate(ownerId);
  work.resume = { id: new Types.ObjectId().toString(), templateId: template._id.toString(),
    templateName: template.name, html: buildHtml(template, work.draft) };
}

export async function prepareLetter(ownerId: string, jobId: string, work: RunWork, signal: AbortSignal) {
  validate(work);
  const supported = supportedInDraft(work, work.draft, work.additions ?? []);
  const candidates = work.agents ? termsFor(work) : [...(work.comparison?.skipped ?? []), ...suggestedTerms(work)];
  const excluded = candidates.filter(term => !supported(term));
  const { template, canonicalCoverLetter, htmlPreview } =
    await composeApplicationLetter(ownerId, jobId, work.sourceId, work.draft, excluded, work.agents && {
      signal, freeOnly: work.agents.integrated,
      onFallback: reason => { (work.agents!.fallbacks ??= {}).letter = reason; },
      onChecked: (model, check) => {
        work.agents!.models.letter = model;
        work.agents!.letterCheck = check;
      },
    });
  work.letter = { id: new Types.ObjectId().toString(), templateId: template._id.toString(),
    templateName: template.name, html: htmlPreview, content: canonicalCoverLetter };
}

export async function templatesCurrent(ownerId: string, work: RunWork) {
  const resume = work.resume && await getResumeTemplate(ownerId, work.resume.templateId);
  if (!resume || buildHtml(resume, work.draft) !== work.resume?.html) return false;
  if (!work.approval?.includeLetter) return true;
  const letter = work.letter && await getCoverLetterTemplate(ownerId, work.letter.templateId);
  return Boolean(letter && work.letter && buildHtml(letter, work.letter.content) === work.letter.html);
}

export async function exportPackage(run: RunRecord, work: RunWork, checkLease: () => Promise<void>) {
  validate(work);
  const { approval, resume, letter } = work;
  if (!approval || !resume || (approval.includeLetter && !letter) ||
    packageDigest(run, work, approval.format, approval.includeLetter) !== approval.digest) {
    throw new ApplicationError('Package changed. Prepare a fresh review.', 409);
  }
  const ownerId = run.ownerId.toString();
  for (const file of [resume, approval.includeLetter && letter]) {
    if (!file) continue;
    await checkLease();
    const isResume = file === resume;
    const selector = { _id: file.id, ownerId, jobId: run.jobId, type: isResume ? 'resume' : 'cover-letter' };
    const content = isResume ? work.draft : letter!.content;
    // Keep one document ID through worker restarts, including a crash between export and attachment.
    const doc = await GeneratedDocument.findOneAndUpdate(selector, { $setOnInsert: {
      ...selector, originalResumeId: work.sourceId, status: 'draft', canonicalContent: content,
      templateId: file.templateId, templateName: file.templateName, createdAt: new Date(), updatedAt: new Date(),
      ...(isResume && { sourceFacts: work.optimizer.baseline, autopilotLog: work.optimizer.progress.activity }),
    } }, { upsert: true, new: true, timestamps: false });
    if (digest(doc.canonicalContent) !== digest(content) || doc.templateId?.toString() !== file.templateId) {
      throw new ApplicationError('An output changed. Prepare a fresh review.', 409);
    }
    if (doc.status === 'draft') await approveGeneratedDocument(ownerId, file.id, isResume ? work.draft : undefined);
    if (doc.status !== 'exported' || !doc.fileName?.endsWith('.' + approval.format)) {
      await checkLease();
      await exportGeneratedDocument(ownerId, file.id, { format: approval.format });
    }
  }
}
