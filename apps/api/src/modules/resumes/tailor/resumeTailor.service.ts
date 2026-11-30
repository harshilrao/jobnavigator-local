import mongoose from 'mongoose';
import { Resume, CoverLetter, type ResumeDoc, type CanonicalResume } from '../resume.model';
import { Persona, type PersonaDoc, type CanonicalResume as PersonaCanonicalResume } from '../../persona/persona.model';
import { Job, type JobDoc } from '../../jobs/job.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_KEYS } from '../../settings/settings.model';
import { launchBackgroundJob, type JobType } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMFeature, JSON_ONLY_NUDGE } from '../../ai/llm';
import { fence } from './promptUtils';

/** Tailored resume output schema (matches remote) */
export interface TailoredResumeOutput {
  summary: string;
  experience: Array<{
    bullets: string[];
    suggested_bullets: string[];
    description: string;
  }>;
  skills: Record<string, string[]>;
}

/** Stage 1: Analyze output */
export interface AnalyzeOutput {
  fitScore: number;
  missingKeywords: Array<{ keyword: string; reason: string }>;
  analysis: string;
}

/** Stage 3: ATS Scan output */
export interface ATSScanOutput {
  atsScore: number;
  flags: Array<{
    type: 'missing_keyword' | 'formatting' | 'date_format' | 'vague_bullet' | 'alignment';
    severity: 'critical' | 'warning' | 'info';
    message: string;
    location: string;
  }>;
  recommendations: string[];
}

/** Resume tailoring input for background job */
export interface TailorResumeJobInput {
  baseResumeId: string; // Resume ID or "persona"
  jobId?: string; // Job ID or undefined for freeform JD
  jdText?: string; // Freeform job description
  ownerId: string;
  runId: string;
}

/** Experience merge result */
interface ExperienceMergeResult {
  mergedExperience: CanonicalResume['experience'];
  mergedCount: number;
}

/**
 * Get the base resume content (either from Resume or Persona)
 */
async function getBaseResumeContent(
  ownerId: string,
  baseResumeId: string
): Promise<{ resume: CanonicalResume; fromPersona: boolean; resumeName: string }> {
  if (baseResumeId === 'persona') {
    const persona = await Persona.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) }).lean();
    if (!persona || !persona.resumeContent) {
      throw new Error('Persona not found or has no resume content');
    }
    return {
      resume: persona.resumeContent as CanonicalResume,
      fromPersona: true,
      resumeName: 'Persona Base Resume',
    };
  }

  const resume = await Resume.findOne({ _id: baseResumeId, ownerId }).lean();
  if (!resume) {
    throw new Error('Base resume not found');
  }
  return {
    resume: resume.jsonData as CanonicalResume,
    fromPersona: false,
    resumeName: resume.name,
  };
}

/**
 * Merge persona experience into base resume experience
 * Matches remote's _merge_persona_experience logic:
 * - Match by company + title root (first word of title)
 * - Deduplicate bullets via Jaccard similarity
 */
function mergePersonaExperience(
  baseExperience: CanonicalResume['experience'],
  personaExperience: CanonicalResume['experience']
): ExperienceMergeResult {
  const baseByKey = new Map<string, CanonicalResume['experience'][0]>();

  // Index base experience by company + title root
  for (const exp of baseExperience) {
    const titleRoot = exp.title.split(' ')[0].toLowerCase();
    const key = `${exp.company.toLowerCase()}|${titleRoot}`;
    baseByKey.set(key, { ...exp, highlights: [...exp.highlights] });
  }

  let mergedCount = 0;

  // Merge persona experience
  for (const personaExp of personaExperience) {
    const titleRoot = personaExp.title.split(' ')[0].toLowerCase();
    const key = `${personaExp.company.toLowerCase()}|${titleRoot}`;

    if (baseByKey.has(key)) {
      // Found matching role - merge bullets with Jaccard dedup
      const baseExp = baseByKey.get(key)!;
      const existingBullets = new Set(baseExp.highlights);

      for (const bullet of personaExp.highlights) {
        // Simple Jaccard-style dedup: check if bullet is substantially similar
        let isDuplicate = false;
        for (const existing of existingBullets) {
          const similarity = jaccardSimilarity(bullet.toLowerCase(), existing.toLowerCase());
          if (similarity > 0.7) { // 70% similarity threshold
            isDuplicate = true;
            break;
          }
        }
        if (!isDuplicate) {
          baseExp.highlights.push(bullet);
          mergedCount++;
          existingBullets.add(bullet);
        }
      }
    } else {
      // New role from persona - add it entirely
      baseByKey.set(key, { ...personaExp, highlights: [...personaExp.highlights] });
      mergedCount += personaExp.highlights.length;
    }
  }

  return {
    mergedExperience: Array.from(baseByKey.values()),
    mergedCount,
  };
}

/**
 * Calculate Jaccard similarity between two strings (word-level)
 */
function jaccardSimilarity(a: string, b: string): number {
  const wordsA = new Set(a.split(/\s+/).filter(w => w.length > 2));
  const wordsB = new Set(b.split(/\s+/).filter(w => w.length > 2));

  if (wordsA.size === 0 && wordsB.size === 0) return 1;
  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let intersection = 0;
  for (const word of wordsA) {
    if (wordsB.has(word)) intersection++;
  }

  const union = wordsA.size + wordsB.size - intersection;
  return intersection / union;
}

/**
 * Get job description text (from job or freeform)
 */
async function getJobDescription(
  ownerId: string,
  jobId?: string,
  jdText?: string
): Promise<{ jdText: string; jobTitle?: string; company?: string; jobId?: string }> {
  if (jdText) {
    return { jdText, jobId: 'freeform' };
  }

  if (!jobId) {
    throw new Error('Either jobId or jdText must be provided');
  }

  const job = await Job.findOne({ _id: jobId, ownerId }).lean();
  if (!job) {
    throw new Error('Job not found');
  }

  // Use description (no cachedPageText in current model)
  const text = job.description || '';
  return { jdText: text, jobTitle: job.title, jobId: job._id.toString() };
}

/**
 * Get configurable prompt for a specific stage
 */
async function getStagePrompt(ownerId: string, stage: 'analyze' | 'rewrite' | 'ats'): Promise<string> {
  const settingKeyMap = {
    analyze: SETTING_KEYS.CV_TAILOR_ANALYZE_PROMPT,
    rewrite: SETTING_KEYS.CV_TAILOR_REWRITE_PROMPT,
    ats: SETTING_KEYS.CV_TAILOR_ATS_PROMPT,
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
    rewrite: `Rewrite my experience section using the 5 missing keywords you identified. Structure every bullet point using Google's XYZ formula: Accomplished [X], as measured by [Y], by doing [Z]. Maintain my authentic experience — do not fabricate achievements. If a bullet point doesn't have a clear metric, use scope, frequency, or qualitative improvement instead.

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

Return ONLY valid JSON with this schema:
{
  "atsScore": number,
  "flags": [
    { "type": "missing_keyword" | "formatting" | "date_format" | "vague_bullet" | "alignment", "severity": "critical" | "warning" | "info", "message": "string", "location": "string" }
  ],
  "recommendations": ["string"]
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

/**
 * Apply tailored output to base resume
 */
function applyTailoredOutput(
  baseResume: CanonicalResume,
  output: TailoredResumeOutput
): { resume: CanonicalResume; suggestedBullets: Array<{ experienceIndex: number; bullets: string[] }> } {
  const tailored = { ...baseResume };

  // Update summary
  tailored.basics.summary = output.summary;

  // Update experience bullets and collect suggested bullets
  const suggestedBullets: Array<{ experienceIndex: number; bullets: string[] }> = [];

  for (let i = 0; i < output.experience.length && i < tailored.experience.length; i++) {
    const tailoredExp = output.experience[i];
    const baseExp = tailored.experience[i];

    // Replace bullets with tailored ones
    baseExp.highlights = tailoredExp.bullets;
    baseExp.description = tailoredExp.description;

    // Store suggested bullets for user review
    if (tailoredExp.suggested_bullets.length > 0) {
      suggestedBullets.push({ experienceIndex: i, bullets: tailoredExp.suggested_bullets });
    }
  }

  // Update skills (merge categories)
  for (const [category, skills] of Object.entries(output.skills)) {
    for (const skillName of skills) {
      const existing = tailored.skills.find(s => s.name.toLowerCase() === skillName.toLowerCase());
      if (existing) {
        existing.category = category;
      } else {
        tailored.skills.push({ name: skillName, category, level: 'intermediate', evidence: '' });
      }
    }
  }

  return { resume: tailored, suggestedBullets };
}

/**
 * Stage 1: Analyze - Rate fit and find missing keywords
 */
async function stage1Analyze(
  ownerId: string,
  baseResume: CanonicalResume,
  jdText: string,
  config: any
): Promise<AnalyzeOutput> {
  const prompt = await getStagePrompt(ownerId, 'analyze');
  const messages = buildStageMessages(baseResume, jdText, prompt);
  return callLLMWithJson<AnalyzeOutput>(messages, config, { temperature: 0.2, maxTokens: 3000 });
}

/**
 * Stage 2: Rewrite - Rewrite experience with XYZ formula using missing keywords
 */
async function stage2Rewrite(
  ownerId: string,
  baseResume: CanonicalResume,
  jdText: string,
  missingKeywords: AnalyzeOutput['missingKeywords'],
  config: any
): Promise<TailoredResumeOutput> {
  const prompt = await getStagePrompt(ownerId, 'rewrite');
  const keywordsText = missingKeywords.map(k => `- ${k.keyword}: ${k.reason}`).join('\n');
  const extraContext = `MISSING KEYWORDS TO INCORPORATE:\n${keywordsText}\n\nIncorporate these keywords naturally into the experience bullets using the XYZ formula.`;
  const messages = buildStageMessages(baseResume, jdText, prompt, extraContext);
  return callLLMWithJson<TailoredResumeOutput>(messages, config, { temperature: 0.2, maxTokens: 4000 });
}

/**
 * Stage 3: ATS Scan - Check rewritten resume against JD
 */
async function stage3ATSScan(
  ownerId: string,
  tailoredResume: CanonicalResume,
  jdText: string,
  config: any
): Promise<ATSScanOutput> {
  const prompt = await getStagePrompt(ownerId, 'ats');
  const messages = buildStageMessages(tailoredResume, jdText, prompt);
  return callLLMWithJson<ATSScanOutput>(messages, config, { temperature: 0.1, maxTokens: 3000 });
}

/**
 * Background implementation for resume tailoring (multi-stage)
 */
async function tailorResumeImpl(input: TailorResumeJobInput): Promise<{ resumeId: string; suggestedBulletsCount: number; stages: { analyze: AnalyzeOutput; ats: ATSScanOutput } }> {
  const { baseResumeId, jobId, jdText, ownerId, runId } = input;

  console.log(`[Tailor] Starting run ${runId} for ${baseResumeId} -> ${jobId || 'freeform'}`);

  // Get base resume content
  const { resume: baseResume, fromPersona, resumeName } = await getBaseResumeContent(ownerId, baseResumeId);

  // Get job description
  const { jdText: resolvedJd, jobTitle, company, jobId: resolvedJobId } = await getJobDescription(ownerId, jobId, jdText);

  // If using persona as base, merge persona experience into base
  let workingResume = baseResume;
  if (fromPersona) {
    const persona = await Persona.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) }).lean();
    if (persona?.resumeContent) {
      const personaResume = persona.resumeContent as PersonaCanonicalResume;
      const { mergedExperience } = mergePersonaExperience(baseResume.experience, personaResume.experience);
      workingResume = { ...baseResume, experience: mergedExperience };
      console.log(`[Tailor] Merged persona experience (${mergedExperience.length} roles)`);
    }
  }

  // Get LLM config for cv_tailor feature
  const config = await getLLMConfig(ownerId, 'cv_tailor');

  // Check if multi-stage is enabled
  const multiStage = await getSetting(ownerId, SETTING_KEYS.CV_TAILOR_MULTI_STAGE);
  const useMultiStage = multiStage === 'true';

  let finalResume = workingResume;
  let analyzeResult: AnalyzeOutput | null = null;
  let atsResult: ATSScanOutput | null = null;

  if (useMultiStage) {
    // Stage 1: Analyze
    console.log(`[Tailor] Stage 1: Analyzing fit and finding missing keywords...`);
    analyzeResult = await stage1Analyze(ownerId, workingResume, resolvedJd, config);
    console.log(`[Tailor] Stage 1 complete: fitScore=${analyzeResult.fitScore}, missingKeywords=${analyzeResult.missingKeywords.length}`);

    // Stage 2: Rewrite with missing keywords
    console.log(`[Tailor] Stage 2: Rewriting experience with XYZ formula...`);
    const rewriteOutput = await stage2Rewrite(ownerId, workingResume, resolvedJd, analyzeResult.missingKeywords, config);
    const { resume: tailoredResume, suggestedBullets } = applyTailoredOutput(workingResume, rewriteOutput);
    finalResume = tailoredResume;

    // Stage 3: ATS Scan
    console.log(`[Tailor] Stage 3: Running ATS scan...`);
    atsResult = await stage3ATSScan(ownerId, finalResume, resolvedJd, config);
    console.log(`[Tailor] Stage 3 complete: atsScore=${atsResult.atsScore}, flags=${atsResult.flags.length}`);

    // Add ATS recommendations to suggested bullets for user awareness
    if (atsResult.recommendations.length > 0) {
      console.log(`[Tailor] ATS Recommendations:`, atsResult.recommendations);
    }
  } else {
    // Legacy single-stage tailoring
    console.log(`[Tailor] Single-stage tailoring...`);
    const prompt = await getSetting(ownerId, fromPersona ? SETTING_KEYS.PERSONA_TAILOR_PROMPT : SETTING_KEYS.CV_TAILOR_PROMPT);
    const effectivePrompt = prompt || `You are an expert resume tailor. Rewrite the resume to align with the job description using the JD's exact vocabulary. Do NOT invent experience, skills, or facts not present in the original resume. Only reformulate, reframe, and reorder existing content. If something is missing, map to the closest truthful concept.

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
}`;

    const messages = buildStageMessages(workingResume, resolvedJd, effectivePrompt);
    const output = await callLLMWithJson<TailoredResumeOutput>(messages, config, { temperature: 0.2, maxTokens: 4000 });
    const { resume: tailoredResume, suggestedBullets } = applyTailoredOutput(workingResume, output);
    finalResume = tailoredResume;
  }

  // Create new Resume document as tailored copy
  const tailoredDoc = await Resume.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    name: `Tailored: ${resumeName} for ${jobTitle || company || 'Custom Job'}`,
    isBase: false,
    parentId: baseResumeId === 'persona' ? undefined : new mongoose.Types.ObjectId(baseResumeId),
    jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : undefined,
    template: 'ATS Standard',
    pageFormat: 'A4',
    jsonData: finalResume,
    suggestedBullets: finalResume.experience
      .map((exp, idx) => exp.suggested_bullets ? { experienceIndex: idx, bullets: exp.suggested_bullets } : null)
      .filter(Boolean) as Array<{ experienceIndex: number; bullets: string[] }>,
  });

  console.log(`[Tailor] Completed run ${runId}, created resume ${tailoredDoc._id}`);

  return {
    resumeId: tailoredDoc._id.toString(),
    suggestedBulletsCount: tailoredDoc.suggestedBullets?.length || 0,
    stages: {
      analyze: analyzeResult!,
      ats: atsResult!,
    },
  };
}

/**
 * Launch background resume tailoring job
 * Returns runId immediately (202 pattern)
 */
export async function launchTailorResume(params: {
  baseResumeId: string;
  jobId?: string;
  jdText?: string;
  ownerId: string;
}): Promise<{ runId: string; deduplicated: boolean }> {
  const scopeKey = `${params.baseResumeId}:${params.jobId || 'freeform'}`;

  return launchBackgroundJob({
    jobType: 'tailor_resume',
    scopeKey,
    ownerId: params.ownerId,
    targetJobId: params.jobId,
    meta: { baseResumeId: params.baseResumeId },
    func: tailorResumeImpl,
    funcArgs: {
      baseResumeId: params.baseResumeId,
      jobId: params.jobId,
      jdText: params.jdText,
      ownerId: params.ownerId,
      runId: '', // Will be filled by launchBackgroundJob
    },
  });
}

/**
 * Get tailoring status (check if in-flight)
 */
export function isTailoringInFlight(ownerId: string, baseResumeId: string, jobId?: string): boolean {
  const scopeKey = `${baseResumeId}:${jobId || 'freeform'}`;
  return require('../../jobs/monitor').isScopeInFlight('tailor_resume', scopeKey, ownerId);
}