import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Resume, GeneratedDocument, type CanonicalResume } from '../resume.model';
import { Persona } from '../../persona/persona.model';
import { Job } from '../../jobs/job.model';
import { OriginalDocument } from '../../documents/document.model';
import { MatchReport } from '../../ai/ai.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_KEYS } from '../../settings/settings.model';
import { getActiveJobsForOwner, launchBackgroundJob } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMConfig } from '../../ai/llm/llmClient';
import { CanonicalResumeSchema } from '@jobnavigator/shared';
import { fence } from './promptUtils';
import { applyCanonicalResumeDefaults, buildHtml, getDefaultResumeTemplate, getResumeTemplate, type TailoredResumeResponse } from '../resume.service';

const texts = z.array(z.string().trim().min(1));
const rewriteSchema = z.object({
  summary: z.string().nullable().optional(),
  experience: z.array(z.object({
    company: z.string().optional(),
    title: z.string().optional(),
    bullets: texts.nullish().transform(value => value ?? []),
    suggested_bullets: texts.nullish().transform(value => value ?? []),
    description: z.string().nullish().transform(value => value ?? ''),
  })),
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
}).transform(scan => ({
  ...scan,
  overallScore: Math.round(scan.formatScore * 0.2 + scan.keywordScore * 0.4 + scan.semanticScore * 0.4),
}));
type ATSScanOutput = z.output<typeof atsSchema>;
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
  changesMade: texts.default([]),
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
    if (document.textExtractionStatus !== 'complete' || !document.extractedText?.trim()) {
      throw new Error('Resume text is unavailable. Upload a PDF or DOCX with selectable text.');
    }
    return { originalText: document.extractedText, originalDocumentId: document._id, name: document.originalFilename };
  }

  const resume = await Resume.findOne({ _id: baseResumeId, ownerId }).lean();
  if (!resume) throw new Error('Base resume not found');
  return { resume: resume.jsonData, originalDocumentId: resume.originalDocumentId, parentId: resume._id, name: resume.name };
}

/**
 * Get job description text (from job or freeform)
 */
async function getJobDescription(
  ownerId: string,
  jobId?: string,
  jdText?: string
): Promise<{ jdText: string; jobTitle: string; jobId?: string }> {
  const job = jobId && await Job.findOne({ _id: jobId, ownerId }).lean();
  if (jobId && !job) throw new Error('Job not found');
  const description = jdText?.trim() || (job && job.description?.trim());
  if (!description) throw new Error('Job description is missing. Add it to the job before tailoring.');
  return { jdText: description, jobTitle: job ? job.title : 'Custom Job', jobId };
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
  const customPrompt = await getSetting(ownerId, settingKeyMap[stage]);
  if (customPrompt) return customPrompt;

  // Fallback defaults (should not be reached since defaults are in SETTING_DEFAULTS)
  const defaults: Record<string, string> = {
    analyze: `Rate my fit for this role out of 10 and identify the top 5 critical keywords from the job description that are missing from my resume. For each missing keyword, explain why it matters for this specific role.

Return ONLY valid JSON with this schema:
{
  "fitScore": number,
  "missingKeywords": [
    { "keyword": "string", "reason": "string" }
  ],
  "analysis": "string"
}`,
    rewrite: `Rewrite my experience section using relevant keywords that are supported by the base resume. Structure every bullet point using Google's XYZ formula: Accomplished [X], as measured by [Y], by doing [Z]. Maintain my authentic experience — do not fabricate achievements. If a bullet point doesn't have a clear metric, use scope, frequency, or qualitative improvement instead.

Return ONLY valid JSON with this schema:
{
  "summary": "string",
  "experience": [
    {
      "bullets": ["string"],
      "suggested_bullets": ["string"],
      "description": "string"
    }
  ],
  "skills": { "category": ["skill1", "skill2"] }
}`,
    ats: `Act as a strict Applicant Tracking System bot. Aggressively scan my updated resume against the original job description. Flag anything that would get me rejected: missing keywords, formatting issues, inconsistent date formats, vague bullet points, or anything that doesn't align with the job requirements. Be harsh — I want to fix everything before I submit.

CRITICAL: Return ONLY valid JSON. No prose, no markdown, no code fences, no explanations.

Return ONLY valid JSON with this exact schema:
{
  "formatScore": 0,
  "keywordScore": 0,
  "semanticScore": 0,
  "overallScore": 0,
  "flags": [
    { "type": "missing_keyword", "severity": "critical", "message": "string", "location": "string" }
  ],
  "recommendations": ["string"]
}

Allowed values:
- formatScore, keywordScore, semanticScore, overallScore: integers 0-100
- type: "missing_keyword" | "formatting" | "date_format" | "vague_bullet" | "alignment"
- severity: "critical" | "warning" | "info"`,
    ats_correction: `You are an expert resume editor. Fix the following ATS issues in the resume while maintaining authenticity. Do NOT invent experience, skills, or facts not present in the original resume.

ISSUES TO FIX:
{{issues}}

Return ONLY valid JSON with this schema:
{
  "resume": {
    "basics": { "name": "string", "email": "string?", "phone": "string?", "location": "string?", "linkedin": "string?", "github": "string?", "website": "string?", "summary": "string?" },
    "skills": [{ "name": "string", "category": "string?", "level": "beginner|intermediate|advanced|expert?", "evidence": "string?" }],
    "experience": [{ "company": "string", "title": "string", "location": "string?", "startDate": "string (ISO)", "endDate": "string? (ISO or 'present')", "current": "boolean", "description": "string", "highlights": "string[]", "technologies": "string[]" }],
    "education": [{ "institution": "string", "degree": "string", "fieldOfStudy": "string?", "location": "string?", "startDate": "string?", "endDate": "string?", "gpa": "string?", "highlights": "string[]" }],
    "projects": [{ "name": "string", "description": "string", "highlights": "string[]", "technologies": "string[]", "url": "string?" }],
    "certifications": [{ "name": "string", "issuer": "string", "date": "string?", "url": "string?" }],
    "languages": [{ "language": "string", "proficiency": "native|fluent|conversational|basic?" }]
  },
  "changesMade": ["string"]
}`,
  };
  return defaults[stage];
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

/** A rewrite changes wording only, keeping source details and unmatched roles. */
function applyTailoredOutput(baseResume: CanonicalResume, output: TailoredResumeOutput): CanonicalResume {
  const experience = baseResume.experience.map((role, index) => {
    const edit = output.experience[index];
    if (!edit || (edit.company && edit.company !== role.company) || (edit.title && edit.title !== role.title)) {
      return role;
    }
    return {
      ...role,
      description: edit.description || role.description,
      highlights: edit.bullets.length >= role.highlights.length ? edit.bullets.slice(0, role.highlights.length) : role.highlights,
      suggested_bullets: [...new Set([...(role.suggested_bullets ?? []), ...edit.suggested_bullets, ...edit.bullets.slice(role.highlights.length)])],
    };
  });

  const requestedSkills = new Set(Object.values(output.skills).flat().map(name => name.trim().toLowerCase()));
  const skills = [...baseResume.skills].sort((left, right) =>
    Number(requestedSkills.has(right.name.toLowerCase())) - Number(requestedSkills.has(left.name.toLowerCase())),
  );
  return {
    ...baseResume,
    basics: { ...baseResume.basics, summary: output.summary?.trim() || baseResume.basics.summary },
    experience,
    skills,
  };
}

async function stage3ATSScan(
  ownerId: string, resume: CanonicalResume, jdText: string, config: LLMConfig,
): Promise<ATSScanOutput | undefined> {
  const prompt = await getStagePrompt(ownerId, 'ats');
  const schemaInstructions = 'Return formatScore, keywordScore and semanticScore as numbers from 0 to 100, flags as an array, and recommendations as an array of strings.';
  try {
    return await callLLMWithJson(
      buildStageMessages(resume, jdText, `${prompt}

${schemaInstructions}`),
      config,
      { temperature: 0.1, maxTokens: 3000, schema: atsSchema },
    );
  } catch {
    return undefined;
  }
}

const actionable = (scan: ResumeScan) =>
  scan.flags.filter(flag => flag.severity === 'critical' || flag.severity === 'warning');

async function correctResume(
  ownerId: string, current: CanonicalResume, jdText: string, scan: ResumeScan, config: LLMConfig,
) {
  const issues = actionable(scan).map(flag => `- ${flag.type}: ${flag.message} (${flag.location})`).join('\n');
  const prompt = await getStagePrompt(ownerId, 'ats_correction');
  const response = await callLLMWithJson(
    buildStageMessages(current, jdText, prompt.replace('{{issues}}', () => issues)),
    config,
    { temperature: 0.1, maxTokens: 4000, schema: correctionSchema },
  );
  const resume = applyTailoredOutput(current, {
    summary: response.resume.basics?.summary,
    skills: {},
    experience: response.resume.experience.map(role => ({
      ...role, bullets: role.highlights, suggested_bullets: [],
    })),
  });
  // Keep comparisons and corrections tied to the actual text candidates.
  const rescanned = await stage3ATSScan(ownerId, resume, jdText, config);
  return rescanned && { resume, scan: rescanned, changesMade: response.changesMade };
}

/**
 * Extract canonical resume from original resume text using AI
 * (Replicated from resume.service.ts for async pipeline)
 */
async function extractCanonicalResume(
  config: LLMConfig,
  resumeText: string
): Promise<CanonicalResume> {
  const systemPrompt = `You are an expert resume parser. Extract structured, factual information from the resume text.
NEVER invent degrees, dates, companies, achievements, skills, or work authorizations.
If information is not present in the resume text, omit the field or use empty arrays.
Return ONLY valid JSON matching the CanonicalResume schema.

Schema:
{
  "basics": { "name": "string", "email": "string?", "phone": "string?", "location": "string?", "linkedin": "string?", "github": "string?", "website": "string?", "summary": "string?" },
  "skills": [{ "name": "string", "category": "string?", "level": "beginner|intermediate|advanced|expert?", "evidence": "string?" }],
  "experience": [{ "company": "string", "title": "string", "location": "string?", "startDate": "string (ISO)", "endDate": "string? (ISO or 'present')", "current": "boolean", "description": "string", "highlights": "string[]", "technologies": "string[]" }],
  "education": [{ "institution": "string", "degree": "string", "fieldOfStudy": "string?", "location": "string?", "startDate": "string?", "endDate": "string?", "gpa": "string?", "highlights": "string[]" }],
  "projects": [{ "name": "string", "description": "string", "highlights": "string[]", "technologies": "string[]", "url": "string?" }],
  "certifications": [{ "name": "string", "issuer": "string", "date": "string?", "url": "string?" }],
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
        if (normalized.success) return normalized.data;
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid resume fields' });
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

const rewriteInstructions = `Keep one experience entry per source role in the same order. Include its company and title exactly as supplied. Preserve source facts and all original highlights. Rephrase details that are supported by this resume. Keep unsupported keywords or new claims out of the summary, descriptions, bullets and skills. Put ideas requiring verification only into suggested_bullets.`;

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
  }

  const workingResume = source.originalText
    ? await extractCanonicalResume(config, source.originalText)
    : parseResume(source.resume).data;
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
        buildStageMessages(workingResume, job.jdText, prompt, matchContext),
        config,
        { schema: analyzeSchema, temperature: 0.2, maxTokens: 2000 },
      );
    } catch {
      warnings.push('The fit analysis was unavailable. The resume was tailored using the job description.');
    }
  }

  const customRewrite = useMultiStage
    ? await getStagePrompt(ownerId, 'rewrite')
    : await getSetting(ownerId, baseResumeId === 'persona' ? SETTING_KEYS.PERSONA_TAILOR_PROMPT : SETTING_KEYS.CV_TAILOR_PROMPT);
  const guidance = [
    matchContext,
    input.instructions && fence(input.instructions, 'TAILORING INSTRUCTIONS'),
    stages.analyze?.missingKeywords.length && fence(JSON.stringify(stages.analyze.missingKeywords), 'KEYWORDS TO CONSIDER'),
  ].filter(Boolean).join('\n\n');

  stages.rewrite = await callLLMWithJson(
    buildStageMessages(
      workingResume, job.jdText,
      `${customRewrite}

${rewriteInstructions}
Return JSON with summary, experience [{ company, title, description, bullets, suggested_bullets }] and skills { category: [skill] }.`,
      guidance,
    ),
    config,
    { schema: rewriteSchema, temperature: 0.2, maxTokens: 6000 },
  );
  let finalResume = applyTailoredOutput(workingResume, stages.rewrite);

  if (useMultiStage) {
    stages.ats = await stage3ATSScan(ownerId, finalResume, job.jdText, config);
    if (!stages.ats) warnings.push('ATS scoring was unavailable for this draft.');
    if (stages.ats && atsCorrection === 'true' && actionable(stages.ats).length) {
      try {
        const corrected = await correctResume(ownerId, finalResume, job.jdText, stages.ats, config);
        if (corrected) {
          const fewerFlags = actionable(corrected.scan).length < actionable(stages.ats).length;
          const betterScore = corrected.scan.overallScore > stages.ats.overallScore;
          if ((fewerFlags && corrected.scan.overallScore >= stages.ats.overallScore)
            || (betterScore && actionable(corrected.scan).length <= actionable(stages.ats).length)) {
            finalResume = corrected.resume;
            stages.ats = corrected.scan;
            stages.corrections = [{ pass: 2, atsResult: corrected.scan, changesMade: corrected.changesMade }];
          }
        } else {
          warnings.push('The ATS correction could not be scored. The initial draft was kept.');
        }
      } catch {
        warnings.push('The ATS correction could not be completed. The initial draft was kept.');
      }
    }
  }

  // Compute changes/diff between workingResume and finalResume
  const changes: TailoredResumeResponse['changes'] = [];
  // Compare basics
  if (workingResume.basics.summary !== finalResume.basics.summary) {
    changes.push({
      section: 'basics',
      field: 'summary',
      original: workingResume.basics.summary ?? null,
      proposed: finalResume.basics.summary ?? '',
      reason: 'Tailored for job alignment',
      isNew: !workingResume.basics.summary,
    });
  }

  // Compare experience bullets and descriptions
  for (let i = 0; i < finalResume.experience.length; i++) {
    const orig = workingResume.experience[i];
    const tailored = finalResume.experience[i];
    if (!orig) continue;

    if (orig.description !== tailored.description) {
      changes.push({
        section: 'experience',
        field: `experience[${i}].description`,
        original: orig.description ?? null,
        proposed: tailored.description ?? '',
        reason: 'Rewritten for job alignment',
        isNew: !orig.description,
      });
    }

    // Compare highlights (bullets)
    const origHighlights = orig.highlights || [];
    const tailoredHighlights = tailored.highlights || [];
    const maxLen = Math.max(origHighlights.length, tailoredHighlights.length);
    for (let j = 0; j < maxLen; j++) {
      const origBullet = origHighlights[j];
      const tailoredBullet = tailoredHighlights[j];
      if (origBullet !== tailoredBullet) {
        changes.push({
          section: 'experience',
          field: `experience[${i}].highlights[${j}]`,
          original: origBullet,
          proposed: tailoredBullet || '',
          reason: j >= origHighlights.length ? 'Added for job alignment' : 'Rewritten for job alignment',
          isNew: j >= origHighlights.length,
        });
      }
    }
  }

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
    pageFormat: 'A4',
    jsonData: finalResume,
    suggestedBullets: finalResume.experience.flatMap((role, experienceIndex) =>
      role.suggested_bullets?.length ? [{ experienceIndex, bullets: role.suggested_bullets }] : [],
    ),
  });

  const generated = await GeneratedDocument.create({
    ownerId,
    jobId: job.jobId || new mongoose.Types.ObjectId(),
    originalResumeId: source.originalDocumentId || source.parentId || tailored._id,
    resumeId: tailored._id,
    matchReportId: input.matchReportId,
    type: 'resume',
    status: 'draft',
    canonicalContent: finalResume,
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
