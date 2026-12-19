import mongoose from 'mongoose';
import { z } from 'zod';
import { reviewResumeFacts, type ResumeFactCorrection, CanonicalResumeSchema, experienceHeading, findJobKeywords, groupResumeSkills, normalizeResumeEducation, renderDocumentTemplate, resumeEntry, resumeExperienceEntry, resumeSummary, resumeText, type JobKeywordCoverage } from '@jobnavigator/shared';
import { Resume, ResumeTemplate, CoverLetterTemplate, GeneratedDocument, type ResumeTemplateDoc, type CoverLetterTemplateDoc, type GeneratedDocumentDoc, type ResumeDoc, type CanonicalResume, type CanonicalCoverLetter, DEFAULT_RESUME_TEMPLATE, DEFAULT_COVER_LETTER_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE, TECHNICAL_RESUME_TEMPLATE, selectableResumeTemplates } from './resume.model';
import { OriginalDocument } from '../documents/document.model';
import { Job } from '../jobs/job.model';
import { MatchReport } from '../ai/ai.model';
import { getEnv } from '../../config/env';
import { createProvider, type AIProvider, buildScoringMessages, sanitizeJDText, type MatchReportOutput } from '../ai/ai.provider';
import { getBucket, readResumeSource } from '../documents/document.service';
import { getSetting, getAccountIdFromOwner } from '../settings/settings.service';
import { SETTING_KEYS } from '../settings/settings.model';
import { exportHtmlToPdf } from './pdfExport';
import { ResumeIntegrityError, validateResume } from './resumeValidation';
import { addTracerLinksToDocument } from './tracerLinks';
import { resumeSectionInstructions, resumeSkillExtractionInstructions, sourcePhrasePattern, sourceResumeFacts, suggestSourceSummary } from './tailor/sourceResumeFacts';
import { isGroundedRewrite, summaryInstructions } from './tailor/resumeRewritePolicy';
import { resumeChanges } from './tailor/resumeChanges';

/** View types for API responses */
export interface ResumeTemplateView {
  id: string;
  ownerId: string;
  name: string;
  description?: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CoverLetterTemplateView {
  id: string;
  ownerId: string;
  name: string;
  description?: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedDocumentView {
  hasAutopilot?: boolean;
  autopilotLog?: GeneratedDocumentDoc['autopilotLog'];
  id: string;
  ownerId: string;
  jobId: string;
  originalResumeId: string;
  matchReportId?: string;
  resumeId?: string;
  type: 'resume' | 'cover-letter';
  status: 'draft' | 'approved' | 'exported';
  canonicalContent: CanonicalResume | CanonicalCoverLetter;
  templateId?: string;
  templateName?: string;
  gridFsFileId?: string;
  fileName?: string;
  createdAt: string;
  updatedAt: string;
  exportedAt?: string;
}

export interface TailoredResumeResponse {
  suggestedJobSkills?: Array<{ name: string; category?: string }>;
  canonicalResume: CanonicalResume;
  originalCanonicalResume: CanonicalResume;
  originalText?: string;
  htmlPreview: string;
  changes: Array<{
    section: string;
    field: string;
    original?: string | null;
    proposed: string;
    reason?: string | null;
    isNew: boolean;
  }>;
  warnings: string[];
  generatedDocumentId: string;
  resumeId?: string;
  autoScore?: MatchReportOutput;
  tracerLinks?: Record<string, string>;
  stages?: {
    keywordCoverage?: JobKeywordCoverage;
    analyze?: {
      fitScore: number;
      missingKeywords: Array<{ keyword: string; reason: string }>;
      analysis: string;
      jobKeywords?: string[];
      requiredKeywords?: string[];
    };
    rewrite?: {
      summary?: string | null;
      experience: Array<{
        bullets: string[];
        suggested_bullets: string[];
        description: string;
      }>;
      skills: Record<string, string[]>;
    };
    ats?: {
      formatScore: number;
      keywordScore: number;
      semanticScore: number;
      overallScore: number;
      flags: Array<{
        type: string;
        severity: string;
        message: string;
        location: string;
      }>;
      recommendations: string[];
    };
    corrections?: Array<{
      pass: number;
      atsResult: {
        formatScore: number;
        keywordScore: number;
        semanticScore: number;
        overallScore: number;
        flags: Array<{
          type: string;
          severity: string;
          message: string;
          location: string;
        }>;
        recommendations: string[];
      };
      changesMade: string[];
    }>;
  };
}

export interface GeneratedCoverLetterResponse {
  canonicalCoverLetter: CanonicalCoverLetter;
  htmlPreview: string;
  warnings: string[];
  generatedDocumentId: string;
  tracerLinks?: Record<string, string>;
}

const templateUpdates = new Map<string, Promise<void>>();

/** Seed missing system templates and refresh layouts without changing saved IDs or account defaults. */
export function ensureDefaultTemplates(ownerId: string): Promise<void> {
  const existing = templateUpdates.get(ownerId);
  if (existing) return existing;

  const update = (async () => {
    const [resumeTemplates, coverTemplates] = await Promise.all([
      ResumeTemplate.find({ ownerId, isSystem: true }),
      CoverLetterTemplate.find({ ownerId, isSystem: true, name: DEFAULT_COVER_LETTER_TEMPLATE.name }),
    ]);

    for (const builtIn of [...selectableResumeTemplates, PROFESSIONAL_RESUME_TEMPLATE]) {
      const { name, description, htmlTemplate, cssTemplate } = builtIn;
      const savedTemplates = resumeTemplates.filter(template => template.name === name);
      if (!savedTemplates.length && selectableResumeTemplates.includes(builtIn)) await ResumeTemplate.create({ ownerId, ...builtIn });
      for (const saved of savedTemplates) {
        if (saved.description !== description || saved.htmlTemplate !== htmlTemplate || saved.cssTemplate !== cssTemplate) {
          await ResumeTemplate.updateOne({ _id: saved._id }, { $set: { description, htmlTemplate, cssTemplate } });
        }
      }
    }

    const { description, htmlTemplate, cssTemplate } = DEFAULT_COVER_LETTER_TEMPLATE;
    if (!coverTemplates.length) await CoverLetterTemplate.create({ ownerId, ...DEFAULT_COVER_LETTER_TEMPLATE });
    for (const saved of coverTemplates) {
      if (saved.description !== description || saved.htmlTemplate !== htmlTemplate || saved.cssTemplate !== cssTemplate) {
        await CoverLetterTemplate.updateOne({ _id: saved._id }, { $set: { description, htmlTemplate, cssTemplate } });
      }
    }
  })().finally(() => templateUpdates.delete(ownerId));

  templateUpdates.set(ownerId, update);
  return update;
}

/** Get user's resume templates */
export async function listResumeTemplates(ownerId: string): Promise<ResumeTemplateView[]> {
  await ensureDefaultTemplates(ownerId);
  const templates = await ResumeTemplate.find({
    ownerId,
    $or: [{ isSystem: { $ne: true } }, { isSystem: true, name: { $in: selectableResumeTemplates.map(t => t.name) } }],
  }).sort({ isDefault: -1, createdAt: 1 });
  const seen = new Set<string>();
  return templates.filter(template => {
    if (!template.isSystem) return true;
    if (seen.has(template.name)) return false;
    seen.add(template.name);
    return true;
  }).map(t => ({
    id: t._id.toString(),
    ownerId: t.ownerId.toString(),
    name: t.name,
    description: t.description,
    isDefault: t.isDefault,
    isSystem: t.isSystem,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  }));
}

/** Get user's cover letter templates */
export async function listCoverLetterTemplates(ownerId: string): Promise<CoverLetterTemplateView[]> {
  await ensureDefaultTemplates(ownerId);
  const templates = await CoverLetterTemplate.find({
    ownerId,
    $or: [{ isSystem: false }, { isSystem: true, name: DEFAULT_COVER_LETTER_TEMPLATE.name }],
  }).sort({ isDefault: -1, createdAt: 1 });
  const firstSystem = templates.find(template => template.isSystem);
  return templates.filter(template => !template.isSystem || template === firstSystem).map(t => ({
    id: t._id.toString(),
    ownerId: t.ownerId.toString(),
    name: t.name,
    description: t.description,
    isDefault: t.isDefault,
    isSystem: t.isSystem,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  }));
}

/** Create a custom resume template */
export async function createResumeTemplate(
  ownerId: string,
  data: { name: string; description?: string; htmlTemplate: string; cssTemplate: string; isDefault?: boolean }
): Promise<ResumeTemplateView> {
  const template = await ResumeTemplate.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    name: data.name,
    description: data.description,
    htmlTemplate: data.htmlTemplate,
    cssTemplate: data.cssTemplate,
    isDefault: data.isDefault ?? false,
    isSystem: false,
  });

  if (data.isDefault) {
    await ResumeTemplate.updateMany(
      { ownerId, _id: { $ne: template._id } },
      { $set: { isDefault: false } }
    );
  }

  return {
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

/** Create a custom cover letter template */
export async function createCoverLetterTemplate(
  ownerId: string,
  data: { name: string; description?: string; htmlTemplate: string; cssTemplate: string; isDefault?: boolean }
): Promise<CoverLetterTemplateView> {
  const template = await CoverLetterTemplate.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    name: data.name,
    description: data.description,
    htmlTemplate: data.htmlTemplate,
    cssTemplate: data.cssTemplate,
    isDefault: data.isDefault ?? false,
    isSystem: false,
  });

  if (data.isDefault) {
    await CoverLetterTemplate.updateMany(
      { ownerId, _id: { $ne: template._id } },
      { $set: { isDefault: false } }
    );
  }

  return {
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

/** Update a template */
export async function updateResumeTemplate(
  ownerId: string,
  templateId: string,
  data: Partial<{ name: string; description?: string; htmlTemplate: string; cssTemplate: string; isDefault: boolean }>
): Promise<ResumeTemplateView | null> {
  const template = await ResumeTemplate.findOne({ _id: templateId, ownerId, isSystem: false });
  if (!template) return null;

  if (data.isDefault) {
    await ResumeTemplate.updateMany(
      { ownerId, _id: { $ne: template._id } },
      { $set: { isDefault: false } }
    );
  }

  Object.assign(template, data);
  await template.save();

  return {
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

export async function updateCoverLetterTemplate(
  ownerId: string,
  templateId: string,
  data: Partial<{ name: string; description?: string; htmlTemplate: string; cssTemplate: string; isDefault: boolean }>
): Promise<CoverLetterTemplateView | null> {
  const template = await CoverLetterTemplate.findOne({ _id: templateId, ownerId, isSystem: false });
  if (!template) return null;

  if (data.isDefault) {
    await CoverLetterTemplate.updateMany(
      { ownerId, _id: { $ne: template._id } },
      { $set: { isDefault: false } }
    );
  }

  Object.assign(template, data);
  await template.save();

  return {
    id: template._id.toString(),
    ownerId: template.ownerId.toString(),
    name: template.name,
    description: template.description,
    isDefault: template.isDefault,
    isSystem: template.isSystem,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

/** Delete a custom template (not system) */
export async function deleteResumeTemplate(ownerId: string, templateId: string): Promise<boolean> {
  const result = await ResumeTemplate.deleteOne({ _id: templateId, ownerId, isSystem: false });
  return result.deletedCount > 0;
}

export async function deleteCoverLetterTemplate(ownerId: string, templateId: string): Promise<boolean> {
  const result = await CoverLetterTemplate.deleteOne({ _id: templateId, ownerId, isSystem: false });
  return result.deletedCount > 0;
}

/** Get template by ID */
export async function getResumeTemplate(ownerId: string, templateId: string): Promise<ResumeTemplateDoc | null> {
  await ensureDefaultTemplates(ownerId);
  return ResumeTemplate.findOne({ _id: templateId, ownerId });
}

export async function getCoverLetterTemplate(ownerId: string, templateId: string): Promise<CoverLetterTemplateDoc | null> {
  await ensureDefaultTemplates(ownerId);
  return CoverLetterTemplate.findOne({ _id: templateId, ownerId });
}

/** Get default templates */
export async function getDefaultResumeTemplate(ownerId: string): Promise<ResumeTemplateDoc> {
  await ensureDefaultTemplates(ownerId);
  let template = await ResumeTemplate.findOne({ ownerId, isDefault: true }).sort({ isSystem: 1, createdAt: 1 });
  if (!template) {
    template = await ResumeTemplate.findOne({ ownerId, isSystem: true, name: DEFAULT_RESUME_TEMPLATE.name });
  }
  if (!template) throw new Error('No resume template found');
  return template;
}

export async function getDefaultCoverLetterTemplate(ownerId: string): Promise<CoverLetterTemplateDoc> {
  await ensureDefaultTemplates(ownerId);
  const custom = await CoverLetterTemplate.findOne({ ownerId, isSystem: false, isDefault: true }).sort({ createdAt: 1 });
  const template = custom ?? await CoverLetterTemplate.findOne({
    ownerId, isSystem: true, name: DEFAULT_COVER_LETTER_TEMPLATE.name,
  }).sort({ createdAt: 1 });
  if (!template) throw new Error('No cover letter template found');
  return template;
}

/** Raw AI response type (all fields optional) */
interface RawCanonicalResume {
  basics?: { name?: string | null; headline?: string | null; email?: string | null; phone?: string | null; location?: string | null; linkedin?: string | null; github?: string | null; website?: string | null; summary?: string | null };
  skills?: Array<{ name: string; category?: string | null; level?: string | null; evidence?: string | null }>;
  experience?: Array<{ company?: string | null; title: string; location?: string | null; startDate?: string | null; endDate?: string | null; current?: boolean | null; description?: string | null; highlights?: string[] | null; technologies?: string[] | null }>;
  education?: Array<{ institution: string; degree: string; fieldOfStudy?: string | null; location?: string | null; startDate?: string | null; endDate?: string | null; gpa?: string | null; highlights?: string[] | null }>;
  projects?: Array<{ name: string; description?: string | null; highlights?: string[] | null; technologies?: string[] | null; url?: string | null }>;
  certifications?: Array<{ name: string; issuer: string; date?: string | null; url?: string | null }>;
  awards?: CanonicalResume['awards'];
  languages?: Array<{ language: string; proficiency?: string | null }>;
}

/** Convert null to undefined for optional fields */
function nullableToUndefined<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

/** Deep-apply defaults to canonical resume from AI response */
export function applyCanonicalResumeDefaults(resume: RawCanonicalResume): CanonicalResume {
  return {
    basics: {
      name: resume.basics?.name ?? '',
      headline: nullableToUndefined(resume.basics?.headline),
      email: nullableToUndefined(resume.basics?.email),
      phone: nullableToUndefined(resume.basics?.phone),
      location: nullableToUndefined(resume.basics?.location),
      linkedin: nullableToUndefined(resume.basics?.linkedin),
      github: nullableToUndefined(resume.basics?.github),
      website: nullableToUndefined(resume.basics?.website),
      summary: nullableToUndefined(resume.basics?.summary),
    },
    skills: (resume.skills ?? []).map(s => ({ name: s.name, category: nullableToUndefined(s.category), level: nullableToUndefined(s.level) as any, evidence: nullableToUndefined(s.evidence) })),
    experience: (resume.experience ?? []).map(e => ({
      company: nullableToUndefined(e.company) ?? '',
      title: e.title,
      location: nullableToUndefined(e.location),
      startDate: nullableToUndefined(e.startDate) ?? '',
      endDate: nullableToUndefined(e.endDate),
      current: e.current ?? false,
      description: nullableToUndefined(e.description) ?? '',
      highlights: e.highlights ?? [],
      technologies: e.technologies ?? [],
    })),
    education: (resume.education ?? []).map(e => ({
      institution: e.institution,
      degree: e.degree,
      fieldOfStudy: nullableToUndefined(e.fieldOfStudy),
      location: nullableToUndefined(e.location),
      startDate: nullableToUndefined(e.startDate),
      endDate: nullableToUndefined(e.endDate),
      gpa: nullableToUndefined(e.gpa),
      highlights: e.highlights ?? [],
    })),
    projects: (resume.projects ?? []).map(p => ({
      name: p.name,
      description: nullableToUndefined(p.description) ?? '',
      highlights: p.highlights ?? [],
      technologies: p.technologies ?? [],
      url: nullableToUndefined(p.url),
    })),
    certifications: (resume.certifications ?? []).map(c => ({
      name: c.name,
      issuer: c.issuer,
      date: nullableToUndefined(c.date),
      url: nullableToUndefined(c.url),
    })),
    awards: resume.awards,
    languages: (resume.languages ?? []).map(l => ({
      language: l.language,
      proficiency: nullableToUndefined(l.proficiency) as any,
    })),
  };
}

/** Extract canonical resume from original resume text using AI */
async function extractCanonicalResume(
  provider: AIProvider,
  resumeText: string,
): Promise<CanonicalResume> {
  const systemPrompt = `You are an expert resume parser. Extract structured, factual information from the resume text.
NEVER invent degrees, dates, companies, achievements, skills, or work authorizations.
Copy full employer and school names exactly. Use one education entry per documented qualification and period. Put the school name only in institution. Use degree for the qualification and fieldOfStudy only for a specialization that is not already in the degree. Do not repeat the school or qualification in highlights.
${resumeSkillExtractionInstructions}
${resumeSectionInstructions}
If information is not present in the resume text, omit the field or use empty arrays.
Return ONLY valid JSON matching the CanonicalResume schema.

Schema:
{
  "basics": { "name": "string", "headline": "string?", "email": "string?", "phone": "string?", "location": "string?", "linkedin": "string?", "github": "string?", "website": "string?", "summary": "string?" },
  "skills": [{ "name": "string", "category": "string?", "level": "beginner|intermediate|advanced|expert?", "evidence": "string?" }],
  "experience": [{ "company": "string", "title": "string", "location": "string?", "startDate": "string (ISO)", "endDate": "string? (ISO or 'present')", "current": "boolean", "description": "string", "highlights": "string[]", "technologies": "string[]" }],
  "education": [{ "institution": "string", "degree": "string", "fieldOfStudy": "string?", "location": "string?", "startDate": "string?", "endDate": "string?", "gpa": "string?", "highlights": "string[]" }],
  "projects": [{ "name": "string", "description": "string", "highlights": "string[]", "technologies": "string[]", "url": "string?" }],
  "certifications": [{ "name": "string", "issuer": "string", "date": "string?", "url": "string?" }],
  "awards": [{ "name": "string", "description": "string?", "issuer": "string", "date": "string?", "url": "string?" }],
  "languages": [{ "language": "string", "proficiency": "native|fluent|conversational|basic?" }]
}`;

  const userPrompt = `RESUME TEXT:
---
${resumeText}
---
Extract the canonical resume JSON.`;

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: userPrompt },
  ];

  console.log('[API] Calling extractCanonicalResume (structuredChat)...');
  const extractionSchema = CanonicalResumeSchema.extend({
    experience: z.array(CanonicalResumeSchema.shape.experience.removeDefault().element.extend({
      company: z.string().nullish().transform(value => value ?? ''),
    })).default([]),
  });
  const result = await provider.structuredChat(messages, extractionSchema, { temperature: 0.1, maxTokens: 4000 });
  console.log('[API] extractCanonicalResume complete');
  const canonical = CanonicalResumeSchema.parse(applyCanonicalResumeDefaults(result));
  if (canonical.experience.some(role => role.company.trim() && !sourcePhrasePattern(role.company).test(resumeText))) {
    throw new Error('The extracted employer names do not match the uploaded resume. Try generating again.');
  }
  return sourceResumeFacts(canonical, resumeText);
}

/** Tailor canonical resume for a specific job using match report */
async function tailorCanonicalResume(
  provider: AIProvider,
  canonicalResume: CanonicalResume,
  jobDescription: string,
  matchReport: MatchReportOutput,
  originalText: string,
  instructions?: string
): Promise<{ canonicalResume: CanonicalResume; changes: TailoredResumeResponse['changes']; warnings: string[] }> {
  const systemPrompt = `You are a career coach tailoring a resume for a specific job.
You have a canonical resume (factual, extracted from the original) and a match report comparing it to the job description.
${summaryInstructions}
Your task: rephrase the summary and work experience to emphasize documented qualifications. Leave the skills section as supplied.
NEVER invent facts, degrees, dates, companies, or achievements.
Only rephrase, reorder, emphasize, or suggest additions that the user must verify.
Return JSON with the tailored canonicalResume, a changes array explaining each edit, and warnings.`;

  const userPrompt = `CANONICAL RESUME:
---
${JSON.stringify(canonicalResume, null, 2)}
---

JOB DESCRIPTION:
---
${sanitizeJDText(jobDescription)}
---

MATCH REPORT:
---
Fit: ${matchReport.fitSummary}
Required skills: ${JSON.stringify(matchReport.requiredSkills, null, 2)}
Relevant keywords: ${matchReport.relevantKeywords.join(', ')}
Cautions: ${matchReport.cautions.join('; ')}
Suggested improvements: ${matchReport.suggestedImprovements.join('; ')}
---
${instructions ? `USER INSTRUCTIONS: ${instructions}` : ''}

Propose a tailored resume. For each change, include: section, field, original (if changed), proposed, reason, isNew (true for additions).`;

  const { RawTailoredResumeResponseSchema, TailoredResumeResponseSchema } = await import('@jobnavigator/shared');
  console.log('[API] Calling tailorCanonicalResume (structuredChat)...');
  const rawResult = await provider.structuredChat(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    RawTailoredResumeResponseSchema,
    { temperature: 0.2, maxTokens: 4000 }
  );
  console.log('[API] tailorCanonicalResume complete');
  // Normalize: accept multiple field names that AI might return
  const canonicalResumeInput = rawResult.canonicalResume ?? rawResult.tailoredResume ?? rawResult.tailoredCanonicalResume;
  if (!canonicalResumeInput) throw new Error('The model did not return a tailored resume. Try again.');
  // Apply defaults to nested fields
  const canonicalResumeResult = applyCanonicalResumeDefaults(canonicalResumeInput);
  if (!canonicalResumeResult.basics.name.trim()) throw new Error('The tailored resume is missing the candidate name. Try again.');
  const keywords = findJobKeywords(jobDescription, [...matchReport.relevantKeywords, ...matchReport.requiredSkills.map(item => item.skill)]);
  const grounded = (before: string | null | undefined, after: string | null | undefined, evidence: string[], field: 'entry' | 'summary' = 'entry') =>
    after && isGroundedRewrite(before ?? '', after, keywords, evidence, originalText, field) ? after : before;
  const experience = canonicalResume.experience.map(role => {
    const edit = canonicalResumeResult.experience.find(item => item.company === role.company && item.title === role.title && item.startDate === role.startDate);
    if (!edit) return role;
    const evidence = [role.title, ...role.technologies];
    return {
      ...role, description: grounded(role.description, edit.description, evidence),
      highlights: role.highlights.map((bullet, index) => grounded(bullet, edit.highlights[index], evidence) ?? bullet),
    };
  });
  const summary = canonicalResumeResult.basics.summary?.trim() || canonicalResume.basics.summary
    || suggestSourceSummary(canonicalResume, originalText);
  const proposed = { ...canonicalResume, basics: { ...canonicalResume.basics, summary }, experience };
  const changes = resumeChanges(canonicalResume, proposed);
  const validation = validateResume(proposed, canonicalResume);
  if (validation.critical.length) throw new ResumeIntegrityError(validation.critical);
  const warnings = [...(rawResult.warnings ?? []), ...validation.warnings];
  // Validate final result against strict schema
  const validated = TailoredResumeResponseSchema.parse({ canonicalResume: proposed, changes, warnings });
  return validated;
}

/** Build HTML from template and canonical data. */
export function buildHtml(
  template: Pick<ResumeTemplateDoc, 'htmlTemplate' | 'cssTemplate'>,
  canonicalContent: CanonicalResume | CanonicalCoverLetter,
): string {
  return renderDocumentTemplate(template.htmlTemplate, template.cssTemplate, { ...canonicalContent });
}

type DocumentPageOptions = {
  margins?: { top: number; right: number; bottom: number; left: number };
  pageSize?: 'A4' | 'Letter';
};

function getDocxPage(options: DocumentPageOptions) {
  const mmToTwips = (mm: number) => Math.round(mm * 1440 / 25.4);
  const margins = options.margins ?? { top: 20, right: 20, bottom: 20, left: 20 };
  return {
    size: options.pageSize !== 'A4'
      ? { width: 12240, height: 15840 }
      : { width: mmToTwips(210), height: mmToTwips(297) },
    margin: {
      top: mmToTwips(margins.top), right: mmToTwips(margins.right),
      bottom: mmToTwips(margins.bottom), left: mmToTwips(margins.left),
    },
  };
}

/** Export canonical resume to DOCX using the docx package */
export async function exportCanonicalResumeToDocx(canonical: CanonicalResume, options: DocumentPageOptions, templateName?: string): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun, ExternalHyperlink, HeadingLevel, AlignmentType } = await import('docx');

  const technical = templateName === TECHNICAL_RESUME_TEMPLATE.name;
  const accent = '00675E';
  const alignment = technical ? AlignmentType.LEFT : AlignmentType.CENTER;
  const children: import('docx').Paragraph[] = [];

  // Helper to add a heading - use the HeadingLevel enum values directly
  const addHeading = (text: string, level: 'Title' | 'Heading1' | 'Heading2' | 'Heading3' | 'Heading4' | 'Heading5' | 'Heading6' = HeadingLevel.HEADING_1) => {
    children.push(new Paragraph({
      children: [new TextRun(technical ? { text, allCaps: true, color: accent, bold: true, size: 21 } : { text })],
      heading: level,
      spacing: { before: 150, after: 65 },
      keepNext: true,
    }));
  };

  // Helper to add a paragraph
  const addParagraph = (text: string, options?: { bold?: boolean; italics?: boolean; size?: number; spacingBefore?: number; spacingAfter?: number }) => {
    children.push(new Paragraph({
      children: [new TextRun({ text: resumeText(text), bold: options?.bold, italics: options?.italics, size: options?.size ?? 22 })],
      spacing: { before: options?.spacingBefore ?? 0, after: options?.spacingAfter ?? (technical ? 50 : 120) },
    }));
  };

  // Helper to add a bullet point
  const addBullet = (text: string, indentLevel = 0) => {
    children.push(new Paragraph({
      children: [new TextRun({ text: resumeText(text), size: 22 })],
      bullet: { level: indentLevel },
      spacing: { before: 20, after: 35 },
      indent: { left: (technical ? 260 : 720) + indentLevel * 360, hanging: technical ? 240 : 360 },
    }));
  };

  // Name
  if (canonical.basics.name) {
    children.push(new Paragraph({
      children: [new TextRun({ text: resumeText(canonical.basics.name), bold: true, size: technical ? 42 : 36, color: technical ? accent : undefined })],
      alignment,
      spacing: { after: 60 },
    }));
  }

  const linkRun = (text: string, link: string) => new ExternalHyperlink({
    link, children: [new TextRun({ text, style: 'Hyperlink' })],
  });
  if (canonical.basics.headline) {
    children.push(new Paragraph({
      children: [new TextRun({ text: resumeText(canonical.basics.headline),
        ...(technical ? { size: 26, color: accent, bold: true } : {}) })],
      alignment,
    }));
  }
  const { email, phone, location, linkedin, github, website } = canonical.basics;
  const contactRuns = [
    email && linkRun(email, `mailto:${email}`),
    phone && new TextRun(resumeText(phone)),
    location && new TextRun(resumeText(location)),
    ...[linkedin, github, website].map((url, index) => url && /^https?:\/\//i.test(url) &&
      linkRun(technical ? ['LinkedIn', 'GitHub', 'Portfolio'][index] : url, url)),
  ].filter((run): run is InstanceType<typeof TextRun> | InstanceType<typeof ExternalHyperlink> => Boolean(run));
  if (contactRuns.length > 0) {
    children.push(new Paragraph({
      children: contactRuns.flatMap((run, index) => index ? [new TextRun('  |  '), run] : [run]),
      alignment,
      spacing: { after: technical ? 40 : 120 },
    }));
  }

  // Summary
  const summary = resumeSummary(canonical.basics.summary);
  if (summary) {
    addHeading('Professional Summary', HeadingLevel.HEADING_2);
    addParagraph(summary);
  }

  if (canonical.skills.length) {
    addHeading('Technical Skills', HeadingLevel.HEADING_2);
    for (const { category, names } of groupResumeSkills(canonical.skills)) {
      addParagraph(category ? `${category}: ${names.join(', ')}` : names.join(', '));
    }
  }

  // Experience
  if (canonical.experience && canonical.experience.length > 0) {
    addHeading(technical ? 'Work Experience' : 'Experience', HeadingLevel.HEADING_2);

    for (const exp of canonical.experience.map(resumeExperienceEntry)) {
      // Job title and company
      const { title, company } = experienceHeading(resumeText(exp.title), resumeText(exp.company));
      // Location and dates
      const metaParts: string[] = [];
      if (exp.location) metaParts.push(exp.location);
      const startDate = exp.startDate || '';
      const endDate = exp.current ? 'Present' : (exp.endDate || '');
      if (startDate || endDate) metaParts.push([startDate, endDate].filter(Boolean).join(' – '));
      const metadata = metaParts.map(resumeText).filter(Boolean).join('  |  ');
      children.push(new Paragraph({
        children: [
          new TextRun({ text: title || company, bold: true, size: technical ? 22 : 26 }),
          ...(title && company ? [new TextRun({ text: `, ${company}`, size: technical ? 22 : 24, color: '333333' })] : []),
          ...(technical && metadata ? [new TextRun({ text: '  |  ' + metadata, size: 19, color: '384B5D' })] : []),
        ],
        keepNext: true,
        spacing: { before: 120, after: 40 },
      }));

      if (!technical && metadata) {
        children.push(new Paragraph({
          children: [new TextRun({ text: metadata, size: 22, color: '666666' })],
          spacing: { before: 0, after: 40 },
        }));
      }

      // Description
      if (exp.description) {
        addParagraph(exp.description, { spacingBefore: 60, spacingAfter: 60 });
      }

      // Highlights (bullets)
      if (exp.highlights && exp.highlights.length > 0) {
        exp.highlights.forEach(bullet => addBullet(bullet));
      }

      // Technologies
      if (exp.additionalTechnologies?.length) {
        children.push(new Paragraph({
          children: [new TextRun({ text: `Technologies: ${exp.additionalTechnologies.map(resumeText).filter(Boolean).join(', ')}`, italics: true, size: 22, color: '666666' })],
          spacing: { before: 60, after: 40 },
        }));
      }
    }
  }

  // Projects
  if (canonical.projects && canonical.projects.length > 0) {
    addHeading('Projects', HeadingLevel.HEADING_2);

    for (const proj of canonical.projects.map(entry => resumeEntry(entry))) {
      children.push(new Paragraph({
        children: [new TextRun({ text: resumeText(proj.name), bold: true, size: 26 })],
        spacing: { before: 120, after: 40 },
      }));

      if (proj.description) {
        addParagraph(proj.description, { spacingBefore: 60, spacingAfter: 60 });
      }

      if (proj.highlights && proj.highlights.length > 0) {
        proj.highlights.forEach(bullet => addBullet(bullet));
      }

      if (proj.additionalTechnologies?.length) {
        children.push(new Paragraph({
          children: [new TextRun({ text: `Technologies: ${proj.additionalTechnologies.map(resumeText).filter(Boolean).join(', ')}`, italics: true, size: 22, color: '666666' })],
          spacing: { before: 60, after: 40 },
        }));
      }

      if (proj.url && /^https?:\/\//i.test(proj.url)) {
        children.push(new Paragraph({
          children: [linkRun(proj.url, proj.url)],
          spacing: { before: 40, after: 40 },
        }));
      }
    }
  }

  // Education
  if (canonical.education && canonical.education.length > 0) {
    addHeading('Education', HeadingLevel.HEADING_2);

    for (const edu of normalizeResumeEducation(canonical.education)) {
      const qualification = [edu.degree, edu.fieldOfStudy].map(resumeText).filter(Boolean).join(', ');
      const institution = resumeText(edu.institution);
      children.push(new Paragraph({
        children: [new TextRun({ text: qualification || institution, bold: true, size: 26 })],
        spacing: { before: 120, after: 40 },
      }));
      if (qualification && institution) addParagraph(institution, { spacingAfter: 40 });

      const eduMeta: string[] = [];
      if (edu.location) eduMeta.push(edu.location);
      if (edu.startDate || edu.endDate) eduMeta.push([edu.startDate, edu.endDate].filter(Boolean).join(' – '));
      if (edu.gpa) eduMeta.push(`GPA: ${edu.gpa}`);
      if (eduMeta.length > 0) {
        children.push(new Paragraph({
          children: [new TextRun({ text: eduMeta.map(resumeText).filter(Boolean).join('  |  '), size: 22, color: '666666' })],
          spacing: { before: 40, after: 40 },
        }));
      }

      if (edu.highlights && edu.highlights.length > 0) {
        edu.highlights.forEach(bullet => addBullet(bullet));
      }
    }
  }

  // Certifications
  if (canonical.certifications && canonical.certifications.length > 0) {
    addHeading('Certifications', HeadingLevel.HEADING_2);
    for (const cert of canonical.certifications) {
      const certParts = [cert.name, cert.issuer];
      if (cert.date) certParts.push(cert.date);
      addParagraph(certParts.join(' — '), { spacingBefore: 60, spacingAfter: 60 });
      if (cert.url) {
        children.push(new Paragraph({
          children: [new TextRun({ text: cert.url, size: 22, color: '2d2d2d' })],
          spacing: { before: 40, after: 40 },
        }));
      }
    }
  }

  if (canonical.awards?.length) {
    addHeading('Achievements and Recognition', HeadingLevel.HEADING_2);
    for (const award of canonical.awards) {
      addParagraph([award.name, award.issuer, award.date].filter(Boolean).join(' | '));
      if (award.description) addParagraph(award.description);
    }
  }

  // Languages
  if (canonical.languages && canonical.languages.length > 0) {
    addHeading('Languages', HeadingLevel.HEADING_2);
    for (const lang of canonical.languages) {
      const langText = lang.language + (lang.proficiency ? ` (${lang.proficiency})` : '');
      addBullet(langText);
    }
  }

  // Create document
  const doc = new Document({
    styles: technical ? { default: { document: { run: { font: 'Arial', size: 21 } } } } : undefined,
    sections: [{
      properties: {
        page: getDocxPage(options),
      },
      children,
    }],
  });

  return Packer.toBuffer(doc);
}

/** Export canonical cover letter to DOCX */
async function exportCanonicalCoverLetterToDocx(letter: CanonicalCoverLetter, options: DocumentPageOptions): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun } = await import('docx');

  const children: import('docx').Paragraph[] = [];

  const addParagraph = (text: string, options?: { bold?: boolean; size?: number; spacingAfter?: number }) => {
    children.push(new Paragraph({
      children: [new TextRun({ text, bold: options?.bold, size: options?.size ?? 24 })],
      spacing: { after: options?.spacingAfter ?? 240 },
    }));
  };

  // Sender info
  if (letter.header.senderName) {
    addParagraph(letter.header.senderName, { bold: true, size: 28, spacingAfter: 60 });
  }
  if (letter.header.senderEmail) addParagraph(letter.header.senderEmail, { size: 22, spacingAfter: 40 });
  if (letter.header.senderPhone) addParagraph(letter.header.senderPhone, { size: 22, spacingAfter: 40 });
  if (letter.header.senderLocation) addParagraph(letter.header.senderLocation, { size: 22, spacingAfter: 240 });

  // Date
  if (letter.header.date) {
    addParagraph(letter.header.date, { size: 22, spacingAfter: 240 });
  }

  // Recipient info
  if (letter.header.recipientName) addParagraph(letter.header.recipientName, { size: 22, spacingAfter: 40 });
  if (letter.header.recipientTitle) addParagraph(letter.header.recipientTitle, { size: 22, spacingAfter: 40 });
  if (letter.header.companyName) addParagraph(letter.header.companyName, { size: 22, spacingAfter: 40 });
  if (letter.header.companyAddress) addParagraph(letter.header.companyAddress, { size: 22, spacingAfter: 240 });

  // Salutation
  if (letter.salutation) {
    addParagraph(letter.salutation, { bold: true, size: 24, spacingAfter: 240 });
  }

  // Body
  if (letter.body && letter.body.length > 0) {
    for (const para of letter.body) {
      addParagraph(para, { size: 24, spacingAfter: 240 });
    }
  }

  // Closing
  if (letter.closing) {
    addParagraph(letter.closing, { size: 24, spacingAfter: 100 });
  }

  // Signature
  if (letter.signature) {
    addParagraph(letter.signature, { bold: true, size: 24 });
  }

  const doc = new Document({
    sections: [{
      properties: {
        page: getDocxPage(options),
      },
      children,
    }],
  });

  return Packer.toBuffer(doc);
}

/** Main function: Tailor resume for a job */
export async function tailorResume(
  ownerId: string,
  input: { originalResumeId: string; jobId: string; matchReportId?: string; templateId?: string; instructions?: string }
): Promise<TailoredResumeResponse> {
  console.log('[API] tailorResume start');
  const env = getEnv();
  const provider = createProvider(env.AI_PROVIDER as 'ollama' | 'fcc-proxy');

  // Fetch original resume
  console.log('[API] Fetching original resume...');
  const originalDoc = await OriginalDocument.findOne({ _id: input.originalResumeId, ownerId, documentType: 'resume', deletedAt: { $exists: false } });
  if (!originalDoc) throw new Error('Original resume not found');
  const originalText = await readResumeSource(originalDoc);
  if (!originalText.trim()) {
    throw new Error('Resume text not extracted or incomplete');
  }
  console.log('[API] Original resume found, text length:', originalText.length);

  // Fetch job
  console.log('[API] Fetching job...');
  const job = await Job.findOne({ _id: input.jobId, ownerId });
  if (!job) throw new Error('Job not found');
  if (!job.description || job.descriptionStatus === 'missing') {
    throw new Error('Job description is missing');
  }
  console.log('[API] Job found:', job.title);

  // Fetch match report if provided
  let matchReport: MatchReportOutput | undefined;
  if (input.matchReportId) {
    console.log('[API] Fetching match report...');
    const report = await MatchReport.findOne({ _id: input.matchReportId, ownerId });
    if (report) matchReport = report.matchReport as MatchReportOutput;
    console.log('[API] Match report found:', !!matchReport);
  }

  // If no match report, create a basic one from scoring
  if (!matchReport) {
    console.log('[API] No match report provided, scoring job...');
    const scored = await provider.structuredChat(
      buildScoringMessages(originalText, job.description),
      (await import('../ai/ai.provider')).MatchReportSchema,
      { temperature: 0.1 }
    );
    matchReport = scored;
    console.log('[API] Job scored, matchScore:', matchReport.matchScore);
  }

  // Extract canonical resume from original
  console.log('[API] Extracting canonical resume...');
  const canonicalResume = await extractCanonicalResume(provider, originalText);
  console.log('[API] Canonical resume extracted');

  // Tailor it for the job
  console.log('[API] Tailoring canonical resume...');
  const { canonicalResume: tailoredResume, changes, warnings } = await tailorCanonicalResume(
    provider,
    canonicalResume,
    job.description,
    matchReport,
    originalText,
    input.instructions
  );
  console.log('[API] Resume tailored, changes:', changes.length);

  // Get template
  console.log('[API] Fetching template...');
  let template: ResumeTemplateDoc;
  if (input.templateId) {
    const t = await getResumeTemplate(ownerId, input.templateId);
    if (!t) throw new Error('Template not found');
    template = t;
  } else {
    template = await getDefaultResumeTemplate(ownerId);
  }
  console.log('[API] Template found:', template.name);

  // Build HTML preview
  console.log('[API] Building HTML preview...');
  const htmlPreview = buildHtml(template, tailoredResume);
  console.log('[API] HTML preview built, length:', htmlPreview.length);

  // Store as draft
  console.log('[API] Storing generated document...');
  const generated = await GeneratedDocument.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    jobId: new mongoose.Types.ObjectId(input.jobId),
    originalResumeId: new mongoose.Types.ObjectId(input.originalResumeId),
    matchReportId: input.matchReportId ? new mongoose.Types.ObjectId(input.matchReportId) : undefined,
    type: 'resume',
    status: 'draft',
    canonicalContent: canonicalResume,
    sourceFacts: canonicalResume,
    templateId: template._id,
    templateName: template.name,
  });
  console.log('[API] Generated document stored:', generated._id);

  console.log('[API] tailorResume complete');

  // Auto-score after tailoring if enabled
  let autoScore: MatchReportOutput | undefined;
  try {
    const autoScoreSetting = await getSetting(getAccountIdFromOwner(ownerId), SETTING_KEYS.TAILOR_AUTO_QUICK_SCORE);
    if (autoScoreSetting !== 'off') {
      console.log('[API] Auto-scoring tailored resume...', { setting: autoScoreSetting });
      autoScore = await provider.structuredChat(
        buildScoringMessages(
          JSON.stringify(tailoredResume, null, 2),
          job.description
        ),
        (await import('../ai/ai.provider')).MatchReportSchema,
        { temperature: 0.1 }
      );
      console.log('[API] Auto-score complete:', autoScore.matchScore);
    }
  } catch (scoreErr) {
    console.warn('[API] Auto-scoring failed:', scoreErr);
    // Don't fail the tailoring if scoring fails
  }

  // Add tracer links
  let tracerLinks: Record<string, string> = {};
  try {
    tracerLinks = await addTracerLinksToDocument(ownerId, {
      jobId: input.jobId,
      documentId: generated._id.toString(),
    });
  } catch (tracerErr) {
    console.warn('[API] Tracer link generation failed:', tracerErr);
  }

  return {
    canonicalResume: tailoredResume,
    originalCanonicalResume: canonicalResume,
    originalText,
    htmlPreview,
    changes,
    warnings,
    generatedDocumentId: generated._id.toString(),
    autoScore,
    tracerLinks,
  };
}

/** Approve a draft and optionally save the resume content selected during review. */
export async function approveGeneratedDocument(
  ownerId: string, documentId: string, canonicalResume?: CanonicalResume, confirmedCorrections: ResumeFactCorrection[] = [],
): Promise<GeneratedDocumentView | null> {
  let sourceFacts: CanonicalResume | undefined;
  let autopilotLog: GeneratedDocumentDoc['autopilotLog'];
  if (canonicalResume) {
    const draft = await GeneratedDocument.findOne({ _id: documentId, ownerId, status: 'draft', type: 'resume' }).select('+sourceFacts +autopilot');
    autopilotLog = draft?.autopilot?.progress.activity;
    canonicalResume = { ...canonicalResume, education: normalizeResumeEducation(canonicalResume.education) };
    if (draft?.sourceFacts) {
      sourceFacts = { ...draft.sourceFacts, education: normalizeResumeEducation(draft.sourceFacts.education) };
    }
    const baseline = sourceFacts && reviewResumeFacts(sourceFacts, canonicalResume, confirmedCorrections).baseline;
    const { critical } = validateResume(canonicalResume, baseline);
    if (critical.length) throw new ResumeIntegrityError(critical);
  }
  const doc = await GeneratedDocument.findOneAndUpdate(
    { _id: documentId, ownerId, status: 'draft', type: canonicalResume ? 'resume' : 'cover-letter',
      'autopilot.progress.status': { $nin: ['running', 'paused'] } },
    { $unset: { autopilot: 1 }, $set: { status: 'approved', ...(canonicalResume ? { canonicalContent: canonicalResume, confirmedCorrections } : {}),
      ...(autopilotLog ? { autopilotLog } : {}),
      ...(sourceFacts ? { sourceFacts } : {}) } },
    { new: true },
  );
  if (doc) return mapGeneratedDocument(doc);

  const existing = await GeneratedDocument.findOne({ _id: documentId, ownerId }).select('+autopilot');
  if (existing?.autopilot && ['running', 'paused'].includes(existing.autopilot.progress.status)) {
    throw new Error('Stop Autopilot before approving this draft.');
  }
  if (existing?.status === 'draft' && existing.type === 'resume') {
    throw new Error('Review the tailored resume and submit the approved content before saving.');
  }
  if (existing && canonicalResume) {
    throw new Error('Only a draft resume can be updated during approval');
  }
  return existing ? mapGeneratedDocument(existing) : null;
}

async function resolveDocumentTemplate(doc: GeneratedDocumentDoc) {
  const ownerId = doc.ownerId.toString();
  if (doc.type === 'resume') {
    const saved = doc.templateId && await getResumeTemplate(ownerId, doc.templateId.toString());
    return saved || await getDefaultResumeTemplate(ownerId);
  }
  const saved = doc.templateId && await getCoverLetterTemplate(ownerId, doc.templateId.toString());
  return saved || await getDefaultCoverLetterTemplate(ownerId);
}

export async function previewGeneratedDocument(ownerId: string, documentId: string): Promise<string | null> {
  const doc = await GeneratedDocument.findOne({ _id: documentId, ownerId });
  return doc && buildHtml(await resolveDocumentTemplate(doc), doc.canonicalContent);
}

/** Export a generated document and store it in GridFS. */
export async function exportGeneratedDocument(
  ownerId: string,
  documentId: string,
  options: DocumentPageOptions & { format: 'pdf' | 'docx' | 'html' }
): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
  const doc = await GeneratedDocument.findOne({ _id: documentId, ownerId }).select('+sourceFacts +confirmedCorrections');
  if (!doc) throw new Error('Generated document not found');
  if (doc.status === 'draft') throw new Error('Document must be approved before export');
  if (doc.type === 'resume') {
    const resume = doc.canonicalContent as CanonicalResume;
    const baseline = doc.sourceFacts && reviewResumeFacts(doc.sourceFacts, resume, doc.confirmedCorrections).baseline;
    const { critical } = validateResume(resume, baseline);
    if (critical.length) throw new ResumeIntegrityError(critical);
  }
  const pageOptions = doc.type === 'resume' && !options.margins
    ? { ...options, margins: { top: 13, right: 13, bottom: 13, left: 13 } }
    : options;

  let buffer: Buffer;
  let contentType: string;
  let extension: string;

  if (options.format === 'docx') {
    buffer = doc.type === 'resume'
      ? await exportCanonicalResumeToDocx(doc.canonicalContent as CanonicalResume, pageOptions, doc.templateName)
      : await exportCanonicalCoverLetterToDocx(doc.canonicalContent as CanonicalCoverLetter, options);
    contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    extension = 'docx';
  } else if (options.format === 'pdf') {
    const html = buildHtml(await resolveDocumentTemplate(doc), doc.canonicalContent);
    buffer = await exportHtmlToPdf(html, { margins: pageOptions.margins, pageSize: pageOptions.pageSize });
    contentType = 'application/pdf';
    extension = 'pdf';
  } else {
    buffer = Buffer.from(buildHtml(await resolveDocumentTemplate(doc), doc.canonicalContent), 'utf-8');
    contentType = 'text/html';
    extension = 'html';
  }

  // Store in GridFS
  const bucket = getBucket();
  const fileName = `${doc.type}-${doc.jobId.toString().slice(0, 8)}-${Date.now()}.${extension}`;
  const uploadStream = bucket.openUploadStream(fileName, {
    contentType,
    metadata: { ownerId, documentType: doc.type, generatedDocumentId: doc._id },
  });

  await new Promise<void>((resolve, reject) => {
    uploadStream.once('finish', resolve);
    uploadStream.once('error', reject);
    uploadStream.end(buffer);
  });

  // Update document with GridFS file ID
  doc.gridFsFileId = uploadStream.id;
  doc.fileName = fileName;
  doc.status = 'exported';
  doc.exportedAt = new Date();
  await doc.save();

  return { buffer, fileName, contentType };
}

/** List generated documents for a user */
export async function listGeneratedDocuments(ownerId: string, jobId?: string): Promise<GeneratedDocumentView[]> {
  const query: Record<string, unknown> = { ownerId };
  if (jobId) query.jobId = jobId;
  const docs = await GeneratedDocument.find(query).select('+autopilot').sort({ createdAt: -1 });
  return docs.map(mapGeneratedDocument);
}

/** Get a single generated document */
export async function getGeneratedDocument(ownerId: string, documentId: string): Promise<GeneratedDocumentView | null> {
  const doc = await GeneratedDocument.findOne({ _id: documentId, ownerId }).select('+autopilotLog');
  return doc ? mapGeneratedDocument(doc) : null;
}

/** Delete a generated document */
export async function deleteGeneratedDocument(ownerId: string, documentId: string): Promise<boolean> {
  const result = await GeneratedDocument.deleteOne({ _id: documentId, ownerId });
  return result.deletedCount > 0;
}

/** Map DB document to view */
function mapGeneratedDocument(doc: GeneratedDocumentDoc): GeneratedDocumentView {
  return {
    ...(doc.autopilot ? { hasAutopilot: true } : {}),
    ...(doc.autopilotLog ? { autopilotLog: doc.autopilotLog } : {}),
    id: doc._id.toString(),
    ownerId: doc.ownerId.toString(),
    jobId: doc.jobId.toString(),
    originalResumeId: doc.originalResumeId.toString(),
    matchReportId: doc.matchReportId?.toString(),
    resumeId: doc.resumeId?.toString(),
    type: doc.type,
    status: doc.status,
    canonicalContent: doc.canonicalContent as CanonicalResume | CanonicalCoverLetter,
    templateId: doc.templateId?.toString(),
    templateName: doc.templateName,
    gridFsFileId: doc.gridFsFileId?.toString(),
    fileName: doc.fileName,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    exportedAt: doc.exportedAt?.toISOString(),
  };
}

/** Resume revision view (for revision history) */
export interface ResumeRevisionView {
  id: string;
  name: string;
  jobId?: string;
  jobTitle?: string;
  template: string;
  createdAt: string;
  isCurrent: boolean;
  changesCount?: number;
  atsScore?: number;
  canonicalResume?: CanonicalResume;
}

// A manual draft starts with the original. Autopilot persists its best version in the generated document.
export async function savedResumeContent(ownerId: string, resumeId: string) {
  const doc = await GeneratedDocument.findOne({ ownerId, resumeId, type: 'resume',
    $or: [{ status: { $in: ['approved', 'exported'] } }, { 'autopilot.progress.id': { $exists: true } }] })
    .select('canonicalContent').sort({ updatedAt: -1 }).lean();
  return doc?.canonicalContent as CanonicalResume | undefined;
}

/** Get revision history for a tailored resume (follows parentId chain) */
export async function getResumeRevisions(ownerId: string, resumeId: string): Promise<ResumeRevisionView[]> {
  const revisions: ResumeRevisionView[] = [];
  let currentId: string | undefined = resumeId;
  let isCurrent = true;

  const seen = new Set<string>();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const resume = await Resume.findOne({ _id: currentId, ownerId }).lean() as ResumeDoc | null;
    if (!resume) break;

    const [job, saved] = await Promise.all([
      resume.jobId ? Job.findOne({ _id: resume.jobId, ownerId }).select('title').lean() : null,
      savedResumeContent(ownerId, currentId),
    ]);

    revisions.push({
      id: resume._id.toString(),
      name: resume.name,
      jobId: resume.jobId?.toString(),
      jobTitle: job?.title,
      template: resume.template,
      createdAt: resume.createdAt.toISOString(),
      isCurrent,
      changesCount: resume.suggestedBullets?.length,
      canonicalResume: saved ?? resume.jsonData,
    });

    currentId = resume.parentId?.toString();
    isCurrent = false;
  }

  return revisions;
}
