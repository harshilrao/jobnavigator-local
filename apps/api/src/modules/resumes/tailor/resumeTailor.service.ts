import { jobOnlyDraft } from './jobOnlyDraft';
import { autoTailor } from './autoTailor';
import { ollamaConfig, startAutopilot } from '../autopilot/service';
import { event } from '../autopilot/activity';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Resume, GeneratedDocument, type CanonicalResume } from '../resume.model';
import { Persona } from '../../persona/persona.model';
import { Job } from '../../jobs/job.model';
import { currentDerivedFields } from '../../jobs/job-description';
import { OriginalDocument } from '../../documents/document.model';
import { readResumeSource } from '../../documents/document.service';
import { MatchReport } from '../../ai/ai.model';
import { PROMPT_VERSION, textChecksum } from '../../ai/ai.provider';
import { buildMatchReport } from '../../ai/matchReport';
import { baseMatch, resumeEvidenceText } from '../baseMatch';
import { addTracerLinksToDocument } from '../tracerLinks';
import type { TailorResumeInput as UploadInput } from '@jobnavigator/shared';
import { getSetting } from '../../settings/settings.service';
import { SETTING_DEFAULTS, SETTING_KEYS } from '../../settings/settings.model';
import { getActiveJobsForOwner, launchBackgroundJob } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMConfig } from '../../ai/llm/llmClient';
import {
  type ResumeWatch, normalizeResumeEducation, summaryFocus, auditJobKeywordCoverage, CanonicalResumeSchema, classifyJobKeywords, findJobKeywords, groupResumeSkills, jobKeywordSpellings, resumeEntry, resumeKeywordEvidence,
} from '@jobnavigator/shared';
import { fence } from './promptUtils';
import { isGroundedRewrite, summaryInstructions } from './resumeRewritePolicy';
import { resumeChanges } from './resumeChanges';
import { validateResume } from '../resumeValidation';
import { resumeSectionInstructions, resumeSkillExtractionInstructions, sourcePhrasePattern, sourceResumeFacts, selectSummarySentences, suggestSourceSummary } from './sourceResumeFacts';
import { applyCanonicalResumeDefaults, buildHtml, getDefaultResumeTemplate, getResumeTemplate, savedResumeContent, type TailoredResumeResponse } from '../resume.service';

const texts = z.array(z.string().trim().min(1));
const rewriteSchema = z.object({
  summary: z.string().nullable().optional(),
  experience: z.array(z.object({
    company: z.string().optional(),
    title: z.string().optional(),
    bullets: texts.nullish().transform(value => value ?? []),
    description: z.string().nullish().transform(value => value ?? ''),
  })),
  projects: z.array(z.object({
    name: z.string(),
    description: z.string().nullish(),
    bullets: texts.nullish().transform(value => value ?? []),
  })).nullish(),
});
type TailoredResumeOutput = z.output<typeof rewriteSchema>;

const analyzeSchema = z.object({
  fitScore: z.coerce.number().min(0).max(10),
  missingKeywords: z.array(z.object({ keyword: z.string(), reason: z.string() })).default([]),
  analysis: z.string().default(''),
  jobKeywords: z.array(z.string()).nullish().transform(value => value?.slice(0, 40) ?? []),
  requiredKeywords: z.array(z.string()).nullish().transform(value => value?.slice(0, 40) ?? []),
});

const atsScore = z.preprocess(
  value => typeof value === 'string' && value.trim() ? Number(value) : value,
  z.number().finite().min(0).max(100),
);
const atsSchema = z.object({
  formatScore: atsScore,
  keywordScore: atsScore,
  semanticScore: atsScore,
  flags: z.array(z.object({
    type: z.string().trim().min(1),
    severity: z.enum(['critical', 'warning', 'info']),
    message: z.string().trim().min(1),
    location: z.string().default(''),
  })).nullish().transform(value => value ?? []),
  recommendations: texts.nullish().transform(value => value ?? []),
});
type ResumeScan = NonNullable<NonNullable<TailoredResumeResponse['stages']>['ats']>;

const correctionSchema = z.object({
  resume: z.object({
    basics: z.object({ summary: z.string().nullish() }).optional(),
    experience: z.array(z.object({
      company: z.string(),
      title: z.string(),
      highlights: texts.nullish().transform(value => value ?? []),
      description: z.string().nullish().transform(value => value ?? ''),
    })).default([]),
  }),
});

interface TailorResumeInput {
  autopilot?: boolean;
  editorOnly?: boolean;
  autoTailor?: boolean;
  baseResumeId: string;
  jobId?: string;
  jdText?: string;
  templateId?: string;
  matchReportId?: string;
  instructions?: string;
  ownerId: string;
}

async function getBaseResumeContent(ownerId: string, baseResumeId: string, automatic = false, originalsOnly = false) {
  if (automatic && baseResumeId === 'job-description') return { resume: { basics: { name: '' } }, name: 'Job description' };
  if (baseResumeId === 'persona') {
    const persona = await Persona.findOne({ ownerId }).lean();
    if (automatic) {
      const basics = persona?.resumeContent?.basics;
      return { name: 'Profile', profileId: persona?._id, resume: { ...persona?.resumeContent, basics: {
        ...basics, name: basics?.name || persona?.fullName || '', email: basics?.email || persona?.email || undefined,
        phone: basics?.phone || persona?.phone,
      } } };
    }
    if (!persona?.resumeContent) throw new Error('Persona not found or has no resume content');
    return { resume: persona.resumeContent, name: 'Persona Base Resume' };
  }

  const document = await OriginalDocument.findOne({
    _id: baseResumeId, ownerId, documentType: 'resume', deletedAt: { $exists: false },
  }).select('+parsedResume').lean();
  if (document) {
    const originalText = await readResumeSource(document);
    if (!originalText.trim()) {
      throw new Error('Resume text is unavailable. Upload a PDF or DOCX with selectable text.');
    }
    // Cache the source only. A job-specific rewrite or a user's edits must never become the next base.
    const sourceHash = createHash('sha256').update('sections-v2\0').update(originalText).digest('hex');
    const cached = document.parsedResume?.sourceHash === sourceHash
      ? CanonicalResumeSchema.safeParse(document.parsedResume.content).data : undefined;
    return { originalText, sourceHash, cached, originalDocumentId: document._id, name: document.originalFilename };
  }

  if (originalsOnly) throw new Error('Original upload unavailable');
  const resume = await Resume.findOne({ _id: baseResumeId, ownerId }).lean();
  if (!resume) throw new Error('Base resume not found');
  const saved = await savedResumeContent(ownerId, baseResumeId);
  return { resume: saved ?? resume.jsonData, originalDocumentId: resume.originalDocumentId, parentId: resume._id, name: resume.name };
}

/**
 * Get job description text (from job or freeform)
 */
async function getJobDescription(
  ownerId: string,
  jobId?: string,
  jdText?: string
): Promise<{ jdText: string; jobTitle: string; jobId?: string; derivedSkills: string[] }> {
  const job = jobId && await Job.findOne({ _id: jobId, ownerId }).lean();
  if (jobId && !job) throw new Error('Job not found');
  const description = jdText?.trim() || (job && job.description?.trim());
  if (!description) throw new Error('Job description is missing. Add it to the job before tailoring.');
  return {
    jdText: description,
    jobTitle: job ? job.title : 'Custom Job',
    jobId,
    derivedSkills: job ? currentDerivedFields(job).derivedSkills : [],
  };
}

/**
 * Get configurable prompt for a specific stage
 */
async function getStagePrompt(ownerId: string, stage: 'analyze' | 'rewrite' | 'ats' | 'ats_correction'): Promise<string> {
  const settingKeyMap = {
    analyze: SETTING_KEYS.CV_TAILOR_ANALYZE_PROMPT,
    rewrite: SETTING_KEYS.CV_TAILOR_REWRITE_PROMPT,
    ats: SETTING_KEYS.CV_TAILOR_ATS_PROMPT,
    ats_correction: SETTING_KEYS.CV_TAILOR_ATS_CORRECTION_PROMPT,
  };
  const key = settingKeyMap[stage];
  return (await getSetting(ownerId, key)) || SETTING_DEFAULTS[key];
}

/**
 * Build the LLM messages for a specific stage
 */
function buildStageMessages(
  baseResume: CanonicalResume,
  jdText: string,
  prompt: string,
  extraContext?: string
): LLMMessage[] {
  const resumeJson = JSON.stringify(baseResume, null, 2);
  const fencedJd = fence(jdText.slice(0, 6000), 'JOB POSTING');

  let userContent = `BASE RESUME:\n${resumeJson}\n\n${fencedJd}`;
  if (extraContext) {
    userContent += `\n\n${extraContext}`;
  }

  return [
    { role: 'system', content: prompt },
    { role: 'user', content: userContent },
  ];
}

/** Keep source facts and only apply edits that pass the same checks as ATS corrections. */
function applyTailoredOutput(
  baseResume: CanonicalResume,
  output: TailoredResumeOutput,
  jobKeywords: string[],
  originalText?: string,
  requiredKeywords?: string[],
) {
  let blockedEdits = 0;
  const keepGrounded = (source: string | null | undefined, proposed: string | null | undefined, evidence: string[], field: 'entry' | 'summary' = 'entry') => {
    if (!proposed || source === proposed) return source;
    if (isGroundedRewrite(source ?? '', proposed, jobKeywords, evidence, originalText, field)) return proposed;
    blockedEdits += 1;
    return source;
  };

  const experience = baseResume.experience.map((role, index) => {
    const edit = output.experience[index];
    if (!edit || (edit.company && edit.company !== role.company) || (edit.title && edit.title !== role.title)) {
      return role;
    }
    const roleEvidence = [role.title, ...role.technologies];
    return resumeEntry({
      ...role,
      description: keepGrounded(role.description, edit.description, roleEvidence),
      highlights: role.highlights.map((bullet, bulletIndex) => keepGrounded(bullet, edit.bullets[bulletIndex], roleEvidence) ?? bullet),
    }, true);
  });

  const projects = baseResume.projects.map((project, index) => {
    const edit = output.projects?.[index];
    if (!edit || edit.name !== project.name) return project;
    return resumeEntry({
      ...project,
      description: keepGrounded(project.description, edit.description, project.technologies) ?? '',
      highlights: project.highlights.map((bullet, position) =>
        keepGrounded(bullet, edit.bullets[position], project.technologies) ?? bullet),
    }, true);
  });

  const skillKey = (name: string) => jobKeywordSpellings(name)[0].toLowerCase();
  const requiredSkillKeys = new Set(requiredKeywords?.map(skillKey));
  const jobSkillKeys = new Set(jobKeywords.map(skillKey));
  const relevance = (name: string) => {
    const key = skillKey(name);
    if (requiredSkillKeys.has(key)) return 2;
    return Number(jobSkillKeys.has(key));
  };
  const skills = requiredKeywords
    ? [...baseResume.skills].sort((left, right) => relevance(right.name) - relevance(left.name))
    : baseResume.skills;
  const summary = output.summary?.trim() || baseResume.basics.summary;
  const conciseSummary = summary &&
    !/\b(?:we|our|you|your)\b/i.test(summary) && !/(?:^|[.!?]\s+)hands-on experience\b/i.test(summary)
    ? selectSummarySentences(summary, jobKeywords) : undefined;
  const resume: CanonicalResume = {
    ...baseResume,
    basics: {
      ...baseResume.basics,
      summary: conciseSummary
        ?? suggestSourceSummary({ experience: baseResume.experience, skills }, originalText),
    },
    experience,
    projects,
    skills,
  };
  return { resume, blockedEdits };
}

async function stage3ATSScan(
  ownerId: string, resume: CanonicalResume, jdText: string, config: LLMConfig,
  jobKeywords: string[], supportedKeywords: string[],
): Promise<ResumeScan | undefined> {
  const prompt = await getStagePrompt(ownerId, 'ats');
  const schemaInstructions = 'Return formatScore, keywordScore and semanticScore as numbers from 0 to 100, flags as an array, and recommendations as an array of strings.';
  try {
    const scan = await callLLMWithJson(
      buildStageMessages(resume, jdText, `${prompt}

${schemaInstructions}
Base semanticScore on distinct, demonstrated qualifications and responsibilities. Repeated terms and restated claims add no credit. Flag awkward or incomplete summary sentences, grammatical errors, near-duplicate bullets or descriptions, and excessive keyword repetition. Identify the affected section and suggest a specific correction.`),
      config,
      { temperature: 0.1, maxTokens: 3000, schema: atsSchema },
    );
    const matched = resumeKeywordEvidence(resume, supportedKeywords).size;
    const keywordScore = jobKeywords.length ? Math.round(100 * matched / jobKeywords.length) : 0;
    return {
      ...scan,
      keywordScore,
      overallScore: Math.round(scan.formatScore * 0.2 + keywordScore * 0.4 + scan.semanticScore * 0.4),
    };
  } catch {
    return undefined;
  }
}

const actionable = (scan: ResumeScan) =>
  scan.flags.filter(flag => flag.severity === 'critical' || flag.severity === 'warning');

async function correctResume(
  ownerId: string, current: CanonicalResume, jdText: string, scan: ResumeScan, config: LLMConfig,
  jobKeywords: string[], supportedKeywords: string[], originalText?: string,
) {
  const issues = actionable(scan).map(flag => `- ${flag.type}: ${flag.message} (${flag.location})`).join('\n');
  const prompt = await getStagePrompt(ownerId, 'ats_correction');
  const response = await callLLMWithJson(
    buildStageMessages(current, jdText, prompt.replace('{{issues}}', () => issues) + '\n' + summaryInstructions + '\n' + keywordInstructions),
    config,
    { temperature: 0.1, maxTokens: 4000, schema: correctionSchema },
  );
  const { resume, blockedEdits } = applyTailoredOutput(current, {
    summary: response.resume.basics?.summary,
    experience: response.resume.experience.map(role => ({
      ...role, bullets: role.highlights,
    })),
  }, jobKeywords, originalText);
  // Keep comparisons and corrections tied to the actual text candidates.
  const rescanned = await stage3ATSScan(ownerId, resume, jdText, config, jobKeywords, supportedKeywords);
  return rescanned && { resume, blockedEdits, scan: rescanned };
}

/**
 * Extract canonical facts from the source resume for tailoring and cover letters.
 */
export async function extractCanonicalResume(
  config: LLMConfig,
  resumeText: string
): Promise<CanonicalResume> {
  const systemPrompt = `You are an expert resume parser. Extract structured, factual information from the resume text.
NEVER invent degrees, dates, companies, achievements, skills, or work authorizations.
Copy the exact contact details, section wording, responsibilities, bullets, employers, skills, languages and metrics in source order. Keep each fact under its documented entry. Preserve date precision. Reserve rewriting for the tailoring step. If information is absent, omit it or use empty arrays.
${resumeSectionInstructions}
${resumeSkillExtractionInstructions}
Copy full employer and school names exactly as printed, including their suffixes and punctuation. Use one education entry per documented qualification and period. Put the school name only in institution. Use degree for the qualification and fieldOfStudy for the specialization if the degree does not already contain it. Do not repeat the school or qualification in highlights.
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

  const messages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  console.log(`[Tailor] Extracting canonical resume: Calling LLM...`);
  return callLLMWithJson(messages, config, {
    temperature: 0.1,
    maxTokens: 6000,
    schema: z.object({ basics: z.object({ name: z.string().trim().min(1) }).passthrough() })
      .passthrough()
      .transform((data, ctx) => {
        const normalized = parseResume(data);
        const source = resumeText.normalize('NFKC');
        if (normalized.success && normalized.data.experience.every(role =>
          !role.company.trim() || sourcePhrasePattern(role.company.normalize('NFKC')).test(source),
        )) return sourceResumeFacts(normalized.data, resumeText);
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'The resume must use employer names found in the source.' });
        return z.NEVER;
      }),
  });
}

function parseResume(data: unknown) {
  try {
    return CanonicalResumeSchema.safeParse(applyCanonicalResumeDefaults(data as CanonicalResume));
  } catch {
    return CanonicalResumeSchema.safeParse(undefined);
  }
}

const rewriteInstructions = `Keep source roles, projects and their order. Copy employer names, role titles and project names exactly. Preserve distinct facts and documented metrics. ${summaryInstructions} Start bullets with concrete verbs. Explain what changed and how, using outcomes only where documented. Vary sentence structure. State every contribution once per entry. A description is optional and only provides context missing from the bullets. Leave it empty if it repeats an accomplishment. Each bullet must describe a different action, scope or outcome. A synonym or paraphrase of another line is a duplicate. Never fill space with a repeated claim or repeat a contribution verbatim across sections. Return only documented responsibilities, outcomes, qualifications and tools.`;
const keywordInstructions = `Use job posting terminology only when equivalent to documented facts. Use supported keywords naturally where each mention adds distinct evidence. Avoid keyword stuffing and repeated wording. Treat unsupported mandatory terms as skill gaps.`;

type BaseSource = Awaited<ReturnType<typeof getBaseResumeContent>>;

async function parseBase(ownerId: string, source: BaseSource, parser: () => Promise<LLMConfig>) {
  if (!source.originalText) {
    const parsed = parseResume(source.resume);
    return parsed.success ? sourceResumeFacts(parsed.data) : undefined;
  }
  if (source.cached) return source.cached;
  const content = await extractCanonicalResume(await parser(), source.originalText);
  await OriginalDocument.updateOne(
    { _id: source.originalDocumentId, ownerId, extractedText: source.originalText, deletedAt: { $exists: false } },
    { $set: { parsedResume: { sourceHash: source.sourceHash, content } } },
    { ignoreUndefined: true },
  );
  return content;
}

function normalizeBase(resume: CanonicalResume) {
  return {
    ...resume,
    experience: resume.experience.map(entry => resumeEntry(entry)),
    projects: resume.projects.map(entry => resumeEntry(entry)),
    education: resume.education.map(entry => ({ ...entry, highlights: resumeEntry(entry).highlights })),
  };
}

// A burst of scrape events can arrive while Ollama is reading a new upload.
const pendingBases = new Map<string, Promise<CanonicalResume | undefined>>();
export async function jobRankingBase(ownerId: string, id: string) {
  const source = await getBaseResumeContent(ownerId, id, true, true);
  const key = [ownerId, id, source.sourceHash].join(':');
  let pending = pendingBases.get(key);
  if (!pending) {
    pending = parseBase(ownerId, source, () => ollamaConfig(ownerId)).finally(() => pendingBases.delete(key));
    pendingBases.set(key, pending);
  }
  const base = await pending;
  if (!base?.basics.name.trim() || !(base.skills.length || base.experience.length || base.projects.length)) return;
  return { resume: CanonicalResumeSchema.parse(normalizeBase(base)), originalText: source.originalText,
    sourceId: (source.originalDocumentId ?? source.profileId)?.toString(), sourceName: source.name };
}

/** Older clients expect the finished draft and optional quick review in one response. */
export function tailorUploadedResume(ownerId: string, { originalResumeId, ...input }: UploadInput) {
  return tailorResumeImpl({ ...input, ownerId, baseResumeId: originalResumeId }, () => {}, 'sync');
}

async function tailorResumeImpl(input: TailorResumeInput, progress: (message: string, watch?: ResumeWatch) => void,
  mode: 'async' | 'sync' = 'async'): Promise<TailoredResumeResponse> {
  const { baseResumeId, ownerId } = input;
  const setup = input.autopilot ? [event('started', 'Reading the source resume and job description.')] : [];
  const [source, job, template, config] = await Promise.all([
    getBaseResumeContent(ownerId, baseResumeId, input.autoTailor || input.autopilot, mode === 'sync'),
    getJobDescription(ownerId, input.jobId, input.jdText),
    input.templateId ? getResumeTemplate(ownerId, input.templateId) : getDefaultResumeTemplate(ownerId),
    input.editorOnly || input.autopilot ? undefined : getLLMConfig(ownerId, 'cv_tailor'),
  ]);
  if (!template) throw new Error('Resume template not found');
  const selectedTemplate = template;

  let matchContext = '';
  let reportedKeywords: string[] = [];
  let reportedRequiredSkills: string[] = [];
  if (input.matchReportId) {
    if (!job.jobId || !source.originalDocumentId) throw new Error('A match report requires an uploaded resume and a saved job');
    const report = await MatchReport.findOne({
      archivedAt: { $exists: false },
      _id: input.matchReportId,
      ownerId,
      jobId: job.jobId,
      resumeId: source.originalDocumentId || baseResumeId,
      status: 'complete',
      ...(mode === 'sync' && { promptVersion: PROMPT_VERSION,
        jdChecksum: textChecksum(job.jdText), resumeChecksum: textChecksum(source.originalText ?? '') }),
    }).lean();
    if (!report) throw new Error('Match report not found for this resume and job');
    matchContext = fence(JSON.stringify(report.matchReport).slice(0, 4000), 'MATCH REPORT');
    const match = z.object({
      relevantKeywords: z.array(z.string()).optional(),
      requiredSkills: z.array(z.object({ skill: z.string(), requirement: z.string().optional() })).optional(),
    }).safeParse(report.matchReport);
    if (match.success) {
      reportedKeywords = match.data.relevantKeywords ?? [];
      reportedRequiredSkills = match.data.requiredSkills?.filter(item => item.requirement === 'required').map(item => item.skill) ?? [];
    }
  }

  if (source.originalText && input.autopilot) {
    const message = source.cached ? 'Reused the previous resume extraction.' : 'Extracting the uploaded resume with Ollama…';
    setup.push(event('scan', message));
    progress(message);
  }
  const parsedResume = await parseBase(ownerId, source, async () =>
    input.autopilot ? ollamaConfig(ownerId) : config ?? getLLMConfig(ownerId, 'cv_tailor'));
  const profile = input.autoTailor && (baseResumeId === 'job-description' || baseResumeId === 'persona');
  if (input.autopilot && baseResumeId === 'persona' && (!parsedResume?.basics.name.trim()
    || !(parsedResume.skills.length || parsedResume.experience.length || parsedResume.projects.length))) {
    throw new Error('Add your name and skills or experience to your profile, or choose an uploaded resume for Autopilot.');
  }
  if (!parsedResume || (!profile && !parsedResume.basics.name.trim())) throw new Error('Could not identify the name on the base resume.');
  const workingResume = normalizeBase(parsedResume);

  const warnings: string[] = [];
  const stages: NonNullable<TailoredResumeResponse['stages']> = {};
  const [multiStage, atsCorrection] = config && !input.autoTailor ? await Promise.all([
    getSetting(ownerId, SETTING_KEYS.CV_TAILOR_MULTI_STAGE),
    getSetting(ownerId, SETTING_KEYS.CV_TAILOR_ATS_CORRECTION),
  ]) : [];
  const useMultiStage = multiStage === 'true';

  if (useMultiStage && config) {
    try {
      const prompt = await getStagePrompt(ownerId, 'analyze');
      stages.analyze = await callLLMWithJson(
        buildStageMessages(
          workingResume, job.jdText,
          prompt + '\nInclude jobKeywords, an array of short, verbatim job terms. Include requiredKeywords for the terms the posting explicitly requires.',
          matchContext,
        ),
        config,
        { schema: analyzeSchema, temperature: 0.2, maxTokens: 2000 },
      );
    } catch {
      warnings.push('The fit analysis was unavailable. The resume was tailored using the job description.');
    }
  }

  const requiredHints = [...reportedRequiredSkills, ...(stages.analyze?.requiredKeywords ?? [])];
  let jobKeywords = findJobKeywords(job.jdText, [
    ...job.derivedSkills,
    ...reportedKeywords,
    ...requiredHints,
    ...(stages.analyze?.jobKeywords ?? []),
    ...(stages.analyze?.missingKeywords.map(item => item.keyword) ?? []),
    ...workingResume.skills.map(skill => skill.name),
    ...[...workingResume.experience, ...workingResume.projects].flatMap(entry => entry.technologies),
  ]);
  let priorities = classifyJobKeywords(job.jdText, jobKeywords, requiredHints);
  if (!config) {
    stages.keywordCoverage = auditJobKeywordCoverage(jobKeywords, workingResume, workingResume, source.originalText);
    for (const item of stages.keywordCoverage.keywords) item.priority = priorities.get(item.keyword);
    if (input.autopilot) {
      workingResume.education = normalizeResumeEducation(workingResume.education);
      progress('Saving the starting draft and checking job terms…');
    }
    const response = await saveDraft(workingResume, []);
    if (input.autopilot) await startAutopilot(ownerId, response.generatedDocumentId, undefined, jobKeywords, setup, source.originalText);
    return response;
  }

  if (profile && !workingResume.basics.summary?.trim() && !workingResume.experience.length &&
    !workingResume.skills.length && !workingResume.projects.length && !workingResume.education.length) {
    const { draft, keywords, options } = await jobOnlyDraft(workingResume, job, jobKeywords, config, progress, warnings);
    stages.keywordCoverage = auditJobKeywordCoverage(keywords, workingResume, draft);
    const response = await saveDraft(draft, []);
    return { ...response, suggestedJobSkills: options };
  }
  if (input.autoTailor) {
    workingResume.education = normalizeResumeEducation(workingResume.education);
    const weights = { Critical: 0, High: 1, Medium: 2, Low: 3 };
    const terms = [...jobKeywords].sort((a, b) => weights[priorities.get(a)!] - weights[priorities.get(b)!]);
    const { draft, discovered, clear } = await autoTailor({
      ownerId, scope: JSON.stringify(input), source: workingResume, description: job.jdText,
      title: job.jobId ? job.jobTitle : undefined, terms, config, warnings, progress,
    });
    if (discovered.length) {
      jobKeywords = findJobKeywords(job.jdText, [...jobKeywords, ...discovered]);
      priorities = classifyJobKeywords(job.jdText, jobKeywords, requiredHints);
    }
    const response = await finish(draft, 0);
    await clear().catch(() => undefined); // TTL also expires abandoned runs.
    return response;
  }

  const supportedKeywords = auditJobKeywordCoverage(jobKeywords, workingResume, workingResume, source.originalText)
    .keywords.filter(item => item.source).map(item => item.keyword);
  const requiredKeywords = supportedKeywords.filter(term => priorities.get(term) === 'Critical');

  const summaryTerms = summaryFocus(job.jdText, jobKeywords).focus;
  const customRewrite = useMultiStage
    ? await getStagePrompt(ownerId, 'rewrite')
    : await getSetting(ownerId, baseResumeId === 'persona' ? SETTING_KEYS.PERSONA_TAILOR_PROMPT : SETTING_KEYS.CV_TAILOR_PROMPT);
  const guidance = [
    matchContext,
    summaryTerms.length > 0 && fence(summaryTerms.join(', '), 'SUMMARY FOCUS TERMS'),
    input.instructions && fence(input.instructions, 'TAILORING INSTRUCTIONS'),
    supportedKeywords.length > 0 && fence(
      supportedKeywords.map(term => `${priorities.get(term)}: ${term}`).join('\n'),
      'JOB TERMS SUPPORTED BY THE ORIGINAL RESUME',
    ),
  ].filter(Boolean).join('\n\n');

  const rewrite = await callLLMWithJson(
    buildStageMessages(
      workingResume, job.jdText,
      `${customRewrite}

${rewriteInstructions}
In the summary, choose relevant SUMMARY FOCUS TERMS from the posting. Where a skill is new, describe it as a career goal rather than prior experience. Omit unrelated durations or technology lists. Do not attribute a listed skill to a particular job without evidence.
${keywordInstructions}
Leave the skills section as supplied. Return JSON with summary, experience [{ company, title, description, bullets }], and projects [{ name, description, bullets }].`,
      guidance,
    ),
    config,
    { schema: rewriteSchema, temperature: 0.2, maxTokens: 6000 },
  );
  const initial = applyTailoredOutput(workingResume, rewrite, jobKeywords, source.originalText, requiredKeywords);
  let finalResume = initial.resume;
  let blockedEdits = initial.blockedEdits;

  if (useMultiStage) {
    stages.ats = await stage3ATSScan(ownerId, finalResume, job.jdText, config, jobKeywords, supportedKeywords);
    if (!stages.ats) warnings.push('ATS scoring was unavailable for this draft.');
    if (stages.ats && atsCorrection === 'true' && actionable(stages.ats).length) {
      try {
        const corrected = await correctResume(ownerId, finalResume, job.jdText, stages.ats, config, jobKeywords, supportedKeywords, source.originalText);
        if (corrected) {
          const fewerFlags = actionable(corrected.scan).length < actionable(stages.ats).length;
          const betterScore = corrected.scan.overallScore > stages.ats.overallScore;
          const previousEvidence = resumeKeywordEvidence(finalResume, supportedKeywords);
          const correctedEvidence = resumeKeywordEvidence(corrected.resume, supportedKeywords);
          const retainsTerms = [...previousEvidence.keys()].every(term => correctedEvidence.has(term));
          const improvesReview = (fewerFlags && corrected.scan.overallScore >= stages.ats.overallScore)
            || (betterScore && actionable(corrected.scan).length <= actionable(stages.ats).length);
          blockedEdits += corrected.blockedEdits;
          const changesMade = corrected.resume.experience.flatMap((role, index) => {
            const previous = finalResume.experience[index];
            const changedRole = previous.description !== role.description
              || role.highlights.some((bullet, bulletIndex) => bullet !== previous.highlights[bulletIndex]);
            return changedRole ? ['Refined the wording for ' + role.title + '.'] : [];
          });
          if (corrected.resume.basics.summary !== finalResume.basics.summary) {
            changesMade.unshift('Updated the professional summary.');
          }
          if (changesMade.length && retainsTerms && improvesReview) {
            finalResume = corrected.resume;
            stages.ats = corrected.scan;
            stages.corrections = [{ pass: 2, atsResult: corrected.scan, changesMade }];
          }
        } else {
          warnings.push('The ATS correction could not be scored. The initial draft was kept.');
        }
      } catch {
        warnings.push('The ATS correction could not be completed. The initial draft was kept.');
      }
    }
  }

  return finish(finalResume, blockedEdits);

  async function finish(finalResume: CanonicalResume, blockedEdits: number) {
    stages.keywordCoverage = auditJobKeywordCoverage(jobKeywords, workingResume, finalResume, source.originalText);
    const validation = validateResume(finalResume, workingResume, { allowMissingDraftName: !!profile });
    if (validation.critical.length) throw new Error(validation.critical.join(' '));
    warnings.push(...validation.warnings);
    for (const entry of stages.keywordCoverage.keywords) entry.priority = priorities.get(entry.keyword);
    stages.rewrite = {
      summary: finalResume.basics.summary,
      experience: finalResume.experience.map(role => ({
        description: role.description ?? '',
        bullets: role.highlights,
        suggested_bullets: role.suggested_bullets ?? [],
      })),
      skills: Object.fromEntries(groupResumeSkills(finalResume.skills).map(({ category, names }) => [category || 'Skills', names])),
    };
    if (blockedEdits > 0) {
      warnings.push('Some proposed edits were left out to preserve job terms and claims supported by your resume.');
    }

    const changes = resumeChanges(workingResume, finalResume);

    for (const flag of stages.ats ? actionable(stages.ats) : []) {
      warnings.push(`[ATS] ${flag.type}: ${flag.message}${flag.location ? ` (${flag.location})` : ''}`);
    }

    return saveDraft(finalResume, changes);
  }

  async function saveDraft(finalResume: CanonicalResume, changes: TailoredResumeResponse['changes']): Promise<TailoredResumeResponse> {
    // Render before writing records so a broken custom template cannot leave an orphan draft.
    const htmlPreview = buildHtml(selectedTemplate, finalResume);
    const tailored = await Resume.create({
      ownerId,
      name: `Tailored: ${source.name} for ${job.jobTitle}`.slice(0, 200),
      isBase: false,
      parentId: source.parentId,
      originalDocumentId: source.originalDocumentId,
      jobId: job.jobId,
      template: selectedTemplate.name,
      pageFormat: 'Letter',
      jsonData: input.autoTailor ? finalResume : workingResume,
    });

    const generated = await GeneratedDocument.create({
      ownerId,
      jobId: job.jobId || new mongoose.Types.ObjectId(),
      originalResumeId: source.originalDocumentId || source.parentId || tailored._id,
      resumeId: tailored._id,
      matchReportId: input.matchReportId,
      type: 'resume',
      status: 'draft',
      canonicalContent: input.autoTailor ? finalResume : workingResume,
      sourceFacts: workingResume,
      templateId: selectedTemplate._id,
      templateName: selectedTemplate.name,
    }).catch(async error => {
      await Resume.deleteOne({ _id: tailored._id }).catch(() => undefined);
      throw error;
    });

    const response: TailoredResumeResponse = {
      canonicalResume: finalResume,
      originalCanonicalResume: workingResume,
      originalText: source.originalText,
      htmlPreview,
      changes,
      warnings,
      generatedDocumentId: generated._id.toString(),
      resumeId: tailored._id.toString(),
      stages,
    };
    if (mode === 'sync' && job.jobId) {
      const setting = await getSetting(ownerId, SETTING_KEYS.TAILOR_AUTO_QUICK_SCORE).catch(() => 'off');
      if (setting !== 'off') {
        const draft = CanonicalResumeSchema.parse(finalResume);
        const match = baseMatch(draft, job.jdText, job.derivedSkills);
        response.autoScore = buildMatchReport(match, resumeEvidenceText(draft), job.jdText);
      }
      response.tracerLinks = await addTracerLinksToDocument(ownerId, {
        jobId: job.jobId, documentId: response.generatedDocumentId,
      }).catch(() => ({}));
    }
    return response;
  }
}

// Keep draft excerpts out of generic job-monitor metadata. The owner-checked
// result route can read the snapshot until the background job expires.
const watches = new WeakMap<object, ResumeWatch>();
export function getResumeWatch(meta?: object) {
  return meta && watches.get(meta);
}

/**
 * Launch background resume tailoring job
 * Returns runId immediately (202 pattern)
 */
export async function launchTailorResume(input: TailorResumeInput): Promise<{ runId: string; deduplicated: boolean }> {
  const meta = { baseResumeId: input.baseResumeId, progress: 'Reading your resume and the posting…' };
  return launchBackgroundJob({
    jobType: 'tailor_resume',
    scopeKey: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    ownerId: input.ownerId,
    targetJobId: input.jobId,
    meta,
    func: args => tailorResumeImpl(args, (message, watch) => {
      meta.progress = message;
      if (watch) watches.set(meta, watch);
    }),
    funcArgs: { ...input },
  });
}

export function isTailoringInFlight(ownerId: string, baseResumeId: string, jobId?: string): boolean {
  return getActiveJobsForOwner(ownerId).some(job =>
    job.jobType === 'tailor_resume' && job.meta?.baseResumeId === baseResumeId && job.targetJobId === jobId
    && (job.status === 'pending' || job.status === 'running'),
  );
}
