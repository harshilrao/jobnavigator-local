import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Resume, GeneratedDocument, type CanonicalResume } from '../resume.model';
import { Persona } from '../../persona/persona.model';
import { Job } from '../../jobs/job.model';
import { OriginalDocument } from '../../documents/document.model';
import { readResumeSource } from '../../documents/document.service';
import { MatchReport } from '../../ai/ai.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_DEFAULTS, SETTING_KEYS } from '../../settings/settings.model';
import { getActiveJobsForOwner, launchBackgroundJob } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMConfig } from '../../ai/llm/llmClient';
import {
  auditJobKeywordCoverage, CanonicalResumeSchema, classifyJobKeywords, containsJobKeyword, findJobKeywords, resumeKeywordEvidence,
} from '@jobnavigator/shared';
import { fence } from './promptUtils';
import { isGroundedRewrite } from './resumeRewritePolicy';
import { resumeChanges } from './resumeChanges';
import { validateResume } from '../resumeValidation';
import { resumeSectionInstructions, sourcePhrasePattern, sourceResumeFacts, suggestSourceSummary } from './sourceResumeFacts';
import { applyCanonicalResumeDefaults, buildHtml, getDefaultResumeTemplate, getResumeTemplate, type TailoredResumeResponse } from '../resume.service';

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
  skills: z.union([
    z.record(texts),
    z.array(z.union([z.string(), z.object({ name: z.string() })])),
  ]).nullish().transform(value => {
    if (!Array.isArray(value)) return value ?? {};
    return { General: value.map(skill => typeof skill === 'string' ? skill : skill.name) };
  }),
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
  baseResumeId: string;
  jobId?: string;
  jdText?: string;
  templateId?: string;
  matchReportId?: string;
  instructions?: string;
  ownerId: string;
}

async function getBaseResumeContent(ownerId: string, baseResumeId: string) {
  if (baseResumeId === 'persona') {
    const persona = await Persona.findOne({ ownerId }).lean();
    if (!persona?.resumeContent) throw new Error('Persona not found or has no resume content');
    return { resume: persona.resumeContent, name: 'Persona Base Resume' };
  }

  const document = await OriginalDocument.findOne({
    _id: baseResumeId, ownerId, documentType: 'resume', deletedAt: { $exists: false },
  }).lean();
  if (document) {
    const originalText = await readResumeSource(document);
    if (!originalText.trim()) {
      throw new Error('Resume text is unavailable. Upload a PDF or DOCX with selectable text.');
    }
    return { originalText, originalDocumentId: document._id, name: document.originalFilename };
  }

  const resume = await Resume.findOne({ _id: baseResumeId, ownerId }).lean();
  if (!resume) throw new Error('Base resume not found');
  const approved = await GeneratedDocument.findOne({ ownerId, resumeId: resume._id, type: 'resume', status: { $in: ['approved', 'exported'] } })
    .select('canonicalContent').sort({ updatedAt: -1 }).lean();
  return { resume: approved?.canonicalContent ?? resume.jsonData, originalDocumentId: resume.originalDocumentId, parentId: resume._id, name: resume.name };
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
    derivedSkills: job ? job.derivedSkills ?? [] : [],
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
  requiredKeywords: string[] = [],
) {
  let blockedEdits = 0;
  const keepGrounded = (source: string | null | undefined, proposed: string | null | undefined, evidence: string[]) => {
    if (!proposed || source === proposed) return source;
    if (isGroundedRewrite(source ?? '', proposed, jobKeywords, evidence, originalText)) return proposed;
    blockedEdits += 1;
    return source;
  };

  const experience = baseResume.experience.map((role, index) => {
    const edit = output.experience[index];
    if (!edit || (edit.company && edit.company !== role.company) || (edit.title && edit.title !== role.title)) {
      return role;
    }
    const roleEvidence = [role.title, ...role.technologies];
    return {
      ...role,
      description: keepGrounded(role.description, edit.description, roleEvidence),
      highlights: role.highlights.map((bullet, bulletIndex) => keepGrounded(bullet, edit.bullets[bulletIndex], roleEvidence) ?? bullet),
    };
  });

  const projects = baseResume.projects.map((project, index) => {
    const edit = output.projects?.[index];
    if (!edit || edit.name !== project.name) return project;
    return {
      ...project,
      description: keepGrounded(project.description, edit.description, project.technologies) ?? '',
      highlights: project.highlights.map((bullet, position) =>
        keepGrounded(bullet, edit.bullets[position], project.technologies) ?? bullet),
    };
  });

  const requestedSkills = new Set(Object.values(output.skills).flat().map(name => name.trim().toLowerCase()));
  const skillMatches = (name: string, term: string) =>
    containsJobKeyword(name, term, true) && containsJobKeyword(term, name, true);
  const skills = [...baseResume.skills];
  if (requiredKeywords.length) {
    const technologies = [...baseResume.experience, ...baseResume.projects].flatMap(entry => entry.technologies);
    for (const term of requiredKeywords) {
      if (skills.some(skill => skillMatches(skill.name, term))) continue;
      const documented = technologies.find(name => skillMatches(name, term));
      if (documented && (!originalText || containsJobKeyword(originalText, documented, true))) skills.push({ name: documented });
    }
  }
  const relevance = (name: string) => {
    if (requiredKeywords.some(term => skillMatches(name, term))) return 3;
    if (jobKeywords.some(term => skillMatches(name, term))) return 2;
    return Number(requestedSkills.has(name.toLowerCase()));
  };
  if (requiredKeywords.length || requestedSkills.size) skills.sort((left, right) => relevance(right.name) - relevance(left.name));
  const summaryEvidence = [
    ...baseResume.skills.map(skill => skill.name),
    ...baseResume.experience.flatMap(role => [role.title, role.description ?? '', ...role.highlights, ...role.technologies]),
    ...baseResume.projects.flatMap(project => [project.description ?? '', ...project.highlights, ...project.technologies]),
  ];
  const summary = keepGrounded(baseResume.basics.summary, output.summary?.trim(), summaryEvidence);
  const conciseSummary = summary && summary.trim().split(/\s+/).length <= 55 &&
    !/\b(?:I|me|my|mine|we|our|you|your)\b/i.test(summary) && !/(?:^|[.!?]\s+)hands-on experience\b/i.test(summary);
  const resume: CanonicalResume = {
    ...baseResume,
    basics: {
      ...baseResume.basics,
      summary: conciseSummary ? summary : suggestSourceSummary({ experience: baseResume.experience, skills }, originalText),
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
    buildStageMessages(current, jdText, prompt.replace('{{issues}}', () => issues) + '\n' + keywordInstructions),
    config,
    { temperature: 0.1, maxTokens: 4000, schema: correctionSchema },
  );
  const { resume, blockedEdits } = applyTailoredOutput(current, {
    summary: response.resume.basics?.summary,
    skills: {},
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
Copy employer names exactly as printed, including their suffixes and punctuation. A skill must be an individual ability, language or tool. A heading such as Programming Languages is a category, never a skill. Put the named tools used in each role in that role's technologies. Leave proficiency levels empty.
Return ONLY valid JSON matching the CanonicalResume schema.

Schema:
{
  "basics": { "name": "string", "headline": "string?", "email": "string?", "phone": "string?", "location": "string?", "linkedin": "string?", "github": "string?", "website": "string?", "summary": "string?" },
  "skills": [{ "name": "string", "category": "string?", "level": "beginner|intermediate|advanced|expert?", "evidence": "string?" }],
  "experience": [{ "company": "string", "title": "string", "location": "string?", "startDate": "string (ISO)", "endDate": "string? (ISO or 'present')", "current": "boolean", "description": "string", "highlights": "string[]", "technologies": "string[]" }],
  "education": [{ "institution": "string", "degree": "string", "fieldOfStudy": "string?", "location": "string?", "startDate": "string?", "endDate": "string?", "gpa": "string?", "highlights": "string[]" }],
  "projects": [{ "name": "string", "description": "string", "highlights": "string[]", "technologies": "string[]", "url": "string?" }],
  "certifications": [{ "name": "string", "issuer": "string", "date": "string?", "url": "string?" }],
  "awards": [{ "name": "string", "issuer": "string", "date": "string?", "url": "string?" }],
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

const rewriteInstructions = `Keep one experience entry per source role and one project entry per source project in the same order. Copy employer names, role titles, and project names exactly. Preserve distinct facts and documented metrics. Write a concise professional summary in complete sentences without first-person pronouns. Use descriptions for context and action-led bullets for distinct contributions. Aim for four to six bullets for relevant roles and two to three for internships when the source contains enough distinct contributions. Use fewer when evidence is limited. Avoid repeating descriptions in bullets. For projects, describe what the project does and how it was implemented when the source states those details. Return only documented responsibilities, outcomes, qualifications and tools.`;
const keywordInstructions = `Use exact job posting terminology when equivalent to documented experience, education, or skills. Include full technical terms and their abbreviations where appropriate. Spread supported keywords across the professional summary, technical skills, work experience, and projects wherever each term is supported in context. Treat Critical 2–4, High 2–3, and Medium 1–2 mentions as flexible guidelines. Use Low terms only where relevant. Prioritize demonstrated work and professional, readable, ATS-compatible text. Avoid keyword stuffing, redundant sentences, and invented qualifications. Treat unsupported mandatory terms as skill gaps.`;

async function tailorResumeImpl(input: TailorResumeInput): Promise<TailoredResumeResponse> {
  const { baseResumeId, ownerId } = input;
  const [source, job, template, config] = await Promise.all([
    getBaseResumeContent(ownerId, baseResumeId),
    getJobDescription(ownerId, input.jobId, input.jdText),
    input.templateId ? getResumeTemplate(ownerId, input.templateId) : getDefaultResumeTemplate(ownerId),
    getLLMConfig(ownerId, 'cv_tailor'),
  ]);
  if (!template) throw new Error('Resume template not found');

  let matchContext = '';
  let reportedKeywords: string[] = [];
  let reportedRequiredSkills: string[] = [];
  if (input.matchReportId) {
    if (!job.jobId || !source.originalDocumentId) throw new Error('A match report requires an uploaded resume and a saved job');
    const report = await MatchReport.findOne({
      _id: input.matchReportId,
      ownerId,
      jobId: job.jobId,
      resumeId: source.originalDocumentId || baseResumeId,
      status: 'complete',
    }).lean();
    if (!report) throw new Error('Match report not found for this resume and job');
    matchContext = fence(JSON.stringify(report.matchReport).slice(0, 4000), 'MATCH REPORT');
    const match = z.object({
      relevantKeywords: z.array(z.string()).optional(),
      requiredSkills: z.array(z.object({ skill: z.string() })).optional(),
    }).safeParse(report.matchReport);
    if (match.success) {
      reportedKeywords = match.data.relevantKeywords ?? [];
      reportedRequiredSkills = match.data.requiredSkills?.map(requirement => requirement.skill) ?? [];
    }
  }

  const parsedSource = source.originalText ? undefined : parseResume(source.resume).data;
  const workingResume = source.originalText
    ? await extractCanonicalResume(config, source.originalText)
    : parsedSource && sourceResumeFacts(parsedSource);
  if (!workingResume?.basics.name.trim()) throw new Error('Could not identify the name on the base resume.');

  const [multiStage, atsCorrection] = await Promise.all([
    getSetting(ownerId, SETTING_KEYS.CV_TAILOR_MULTI_STAGE),
    getSetting(ownerId, SETTING_KEYS.CV_TAILOR_ATS_CORRECTION),
  ]);
  const useMultiStage = multiStage === 'true';
  const warnings: string[] = [];
  const stages: NonNullable<TailoredResumeResponse['stages']> = {};

  if (useMultiStage) {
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
  const jobKeywords = findJobKeywords(job.jdText, [
    ...job.derivedSkills,
    ...reportedKeywords,
    ...requiredHints,
    ...(stages.analyze?.jobKeywords ?? []),
    ...(stages.analyze?.missingKeywords.map(item => item.keyword) ?? []),
    ...workingResume.skills.map(skill => skill.name),
    ...[...workingResume.experience, ...workingResume.projects].flatMap(entry => entry.technologies),
  ]);
  const supportedKeywords = auditJobKeywordCoverage(jobKeywords, workingResume, workingResume, source.originalText)
    .keywords.filter(item => item.source).map(item => item.keyword);
  const priorities = classifyJobKeywords(job.jdText, jobKeywords, requiredHints);
  const requiredKeywords = supportedKeywords.filter(term => priorities.get(term) === 'Critical');

  const customRewrite = useMultiStage
    ? await getStagePrompt(ownerId, 'rewrite')
    : await getSetting(ownerId, baseResumeId === 'persona' ? SETTING_KEYS.PERSONA_TAILOR_PROMPT : SETTING_KEYS.CV_TAILOR_PROMPT);
  const guidance = [
    matchContext,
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
${keywordInstructions}
Return JSON with summary, experience [{ company, title, description, bullets }], projects [{ name, description, bullets }], and skills { category: [skill] }.`,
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

  stages.keywordCoverage = auditJobKeywordCoverage(jobKeywords, workingResume, finalResume, source.originalText);
  const validation = validateResume(finalResume, workingResume);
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
    skills: { Skills: finalResume.skills.map(skill => skill.name) },
  };
  if (blockedEdits > 0) {
    warnings.push('Some proposed edits were left out to preserve job terms and claims supported by your resume.');
  }

  const changes = resumeChanges(workingResume, finalResume);

  for (const flag of stages.ats ? actionable(stages.ats) : []) {
    warnings.push(`[ATS] ${flag.type}: ${flag.message}${flag.location ? ` (${flag.location})` : ''}`);
  }

  // Render before writing records so a broken custom template cannot leave an orphan draft.
  const htmlPreview = buildHtml(template, finalResume);
  const tailored = await Resume.create({
    ownerId,
    name: `Tailored: ${source.name} for ${job.jobTitle}`.slice(0, 200),
    isBase: false,
    parentId: source.parentId,
    originalDocumentId: source.originalDocumentId,
    jobId: job.jobId,
    template: template.name,
    pageFormat: 'Letter',
    jsonData: workingResume,
  });

  const generated = await GeneratedDocument.create({
    ownerId,
    jobId: job.jobId || new mongoose.Types.ObjectId(),
    originalResumeId: source.originalDocumentId || source.parentId || tailored._id,
    resumeId: tailored._id,
    matchReportId: input.matchReportId,
    type: 'resume',
    status: 'draft',
    canonicalContent: workingResume,
    sourceFacts: workingResume,
    templateId: template._id,
    templateName: template.name,
  }).catch(async error => {
    await Resume.deleteOne({ _id: tailored._id }).catch(() => undefined);
    throw error;
  });

  // Return full TailoredResumeResponse structure
  return {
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
}

/**
 * Launch background resume tailoring job
 * Returns runId immediately (202 pattern)
 */
export async function launchTailorResume(input: TailorResumeInput): Promise<{ runId: string; deduplicated: boolean }> {
  return launchBackgroundJob({
    jobType: 'tailor_resume',
    scopeKey: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    ownerId: input.ownerId,
    targetJobId: input.jobId,
    meta: { baseResumeId: input.baseResumeId },
    func: tailorResumeImpl,
    funcArgs: { ...input },
  });
}

export function isTailoringInFlight(ownerId: string, baseResumeId: string, jobId?: string): boolean {
  return getActiveJobsForOwner(ownerId).some(job =>
    job.jobType === 'tailor_resume' && job.meta?.baseResumeId === baseResumeId && job.targetJobId === jobId
    && (job.status === 'pending' || job.status === 'running'),
  );
}
