import mongoose from 'mongoose';
import { Resume, CoverLetter, GeneratedDocument, ResumeTemplate, type ResumeDoc, type CanonicalResume, type GeneratedDocumentDoc } from '../resume.model';
import { Persona, type PersonaDoc, type CanonicalResume as PersonaCanonicalResume } from '../../persona/persona.model';
import { Job, type JobDoc } from '../../jobs/job.model';
import { OriginalDocument, type OriginalDocumentDoc } from '../../documents/document.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_KEYS } from '../../settings/settings.model';
import { launchBackgroundJob, isScopeInFlight, type JobType } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMFeature, type LLMConfig } from '../../../modules/ai/llm/llmClient';
import { getEnv } from '../../../config/env';
import { CanonicalResumeSchema } from '@jobnavigator/shared';
import { fence } from './promptUtils';
import { buildHtml } from '../resume.service';
import { applyCanonicalResumeDefaults, type TailoredResumeResponse, ensureDefaultTemplates } from '../resume.service';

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

/** Stage 3: ATS Scan output - Three scores for strict audit */
export interface ATSScanOutput {
  formatScore: number;      // 0-100: formatting, structure, date consistency
  keywordScore: number;     // 0-100: keyword coverage vs JD
  semanticScore: number;    // 0-100: semantic alignment with role requirements
  overallScore: number;     // Weighted average (format 20%, keyword 40%, semantic 40%)
  flags: Array<{
    type: 'missing_keyword' | 'formatting' | 'date_format' | 'vague_bullet' | 'alignment';
    severity: 'critical' | 'warning' | 'info';
    message: string;
    location: string;
  }>;
  recommendations: string[];
}

/** Stage 4: ATS Correction output */
export interface ATSCorrectionOutput {
  resume: CanonicalResume;
  changesMade: string[];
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
 * Get the base resume content (from OriginalDocument, Resume, or Persona)
 */
async function getBaseResumeContent(
  ownerId: string,
  baseResumeId: string
): Promise<{ resume: CanonicalResume; fromPersona: boolean; resumeName: string; source: 'original' | 'resume' | 'persona' }> {
  // Handle "persona" special case first - avoids ObjectId cast error
  if (baseResumeId === 'persona') {
    const persona = await Persona.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) }).lean();
    if (!persona || !persona.resumeContent) {
      throw new Error('Persona not found or has no resume content');
    }
    return {
      resume: persona.resumeContent as CanonicalResume,
      fromPersona: true,
      resumeName: 'Persona Base Resume',
      source: 'persona',
    };
  }

  // First try OriginalDocument (uploaded files) - only if baseResumeId is a valid ObjectId
  let originalDoc = null;
  if (mongoose.Types.ObjectId.isValid(baseResumeId)) {
    originalDoc = await OriginalDocument.findOne({ _id: baseResumeId, ownerId, deletedAt: { $exists: false } }).lean();
  }
  if (originalDoc) {
    if (originalDoc.textExtractionStatus !== 'complete' || !originalDoc.extractedText) {
      throw new Error('Resume text not extracted or incomplete');
    }
    // Extract canonical resume from the original document text
    // This will be done later in the pipeline, so we return a placeholder
    // The actual extraction happens in tailorResumeImpl
    return {
      resume: { basics: { name: '' }, skills: [], experience: [], education: [], projects: [], certifications: [], languages: [] } as CanonicalResume,
      fromPersona: false,
      resumeName: originalDoc.originalFilename,
      source: 'original',
    };
  }

  // Then try Resume (stored tailored resumes) - only if valid ObjectId
  if (mongoose.Types.ObjectId.isValid(baseResumeId)) {
    const resume = await Resume.findOne({ _id: baseResumeId, ownerId }).lean();
    if (resume) {
      return {
        resume: resume.jsonData as CanonicalResume,
        fromPersona: false,
        resumeName: resume.name,
        source: 'resume',
      };
    }
  }

  throw new Error('Base resume not found');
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

  // Update skills (merge categories) - handle both Record<string, string[]> and array formats
  const skillsInput = output.skills;
  if (skillsInput && typeof skillsInput === 'object' && !Array.isArray(skillsInput)) {
    // Expected format: Record<string, string[]> (category -> skill names)
    for (const [category, skills] of Object.entries(skillsInput)) {
      if (Array.isArray(skills)) {
        for (const skillName of skills) {
          const existing = tailored.skills.find(s => s.name.toLowerCase() === skillName.toLowerCase());
          if (existing) {
            existing.category = category;
          } else {
            tailored.skills.push({ name: skillName, category, level: 'intermediate', evidence: '' });
          }
        }
      }
    }
  } else if (Array.isArray(skillsInput)) {
    // LLM returned array instead of Record - treat as uncategorized skills
    for (const skill of skillsInput) {
      const name = typeof skill === 'string' ? skill : (skill?.name || String(skill));
      const existing = tailored.skills.find(s => s.name.toLowerCase() === name.toLowerCase());
      if (!existing) {
        tailored.skills.push({ name, category: 'General', level: 'intermediate', evidence: '' });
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
  console.log(`[Tailor] Stage 1: Calling LLM (analyze)...`);
  const result = await callLLMWithJson<AnalyzeOutput>(messages, config, { temperature: 0.2, maxTokens: 3000 });
  console.log(`[Tailor] Stage 1: LLM returned successfully`);
  return result;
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
  console.log(`[Tailor] Stage 2: Calling LLM (rewrite)...`);
  const result = await callLLMWithJson<TailoredResumeOutput>(messages, config, { temperature: 0.2, maxTokens: 4000 });
  console.log(`[Tailor] Stage 2: LLM returned successfully`);
  return result;
}

/**
 * Stage 3: ATS Scan - Check rewritten resume against JD (three scores)
 * Falls back to simplified three-score schema if primary fails, then to defaults if both fail
 */
async function stage3ATSScan(
  ownerId: string,
  tailoredResume: CanonicalResume,
  jdText: string,
  config: any
): Promise<ATSScanOutput> {
  const prompt = await getStagePrompt(ownerId, 'ats');
  const messages = buildStageMessages(tailoredResume, jdText, prompt);
  console.log(`[Tailor] Stage 3: Calling LLM (ats)...`);

  try {
    const result = await callLLMWithJson<ATSScanOutput>(messages, config, { temperature: 0.1, maxTokens: 8000 });
    console.log(`[Tailor] Stage 3: LLM returned successfully (three-score) - format=${result.formatScore}, keyword=${result.keywordScore}, semantic=${result.semanticScore}, overall=${result.overallScore}`);
    return result;
  } catch (e) {
    console.warn(`[Tailor] Stage 3: Primary three-score failed, trying simplified three-score fallback: ${e instanceof Error ? e.message : String(e)}`);

    // Fallback: simplified three-score schema (same structure, less verbose prompt)
    const fallbackPrompt = `Scan this resume against the job description. Return ONLY JSON:

{
  "formatScore": 0,
  "keywordScore": 0,
  "semanticScore": 0,
  "overallScore": 0,
  "flags": [{"type": "missing_keyword", "severity": "warning", "message": "string", "location": "string"}],
  "recommendations": ["string"]
}

Scores: 0-100 integers. overallScore = weighted avg (format 20%, keyword 40%, semantic 40%).
Types: missing_keyword|formatting|date_format|vague_bullet|alignment
Severity: critical|warning|info`;

    const fallbackMessages = buildStageMessages(tailoredResume, jdText, fallbackPrompt);
    try {
      const fallbackResult = await callLLMWithJson<ATSScanOutput>(fallbackMessages, config, { temperature: 0.1, maxTokens: 8000 });

      // Validate scores are in range
      const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
      const derived: ATSScanOutput = {
        formatScore: clamp(fallbackResult.formatScore),
        keywordScore: clamp(fallbackResult.keywordScore),
        semanticScore: clamp(fallbackResult.semanticScore),
        overallScore: clamp(fallbackResult.overallScore),
        flags: Array.isArray(fallbackResult.flags) ? fallbackResult.flags : [],
        recommendations: Array.isArray(fallbackResult.recommendations) ? fallbackResult.recommendations : [],
      };

      console.log(`[Tailor] Stage 3: Fallback three-score succeeded - format=${derived.formatScore}, keyword=${derived.keywordScore}, semantic=${derived.semanticScore}, overall=${derived.overallScore}`);
      return derived;
    } catch (fallbackError) {
      // Both three-score attempts failed - return neutral default
      console.error(`[Tailor] Stage 3: Fallback also failed, using neutral default: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`);
      return {
        formatScore: 50,
        keywordScore: 50,
        semanticScore: 50,
        overallScore: 50,
        flags: [],
        recommendations: ['ATS scan could not complete - manual review recommended'],
      };
    }
  }
}

/**
 * Stage 4: ATS Correction - Auto-fix critical/warning flags and re-scan
 * Max 2 passes total (initial scan + 1 correction)
 */
async function stage4ATSCorrection(
  ownerId: string,
  tailoredResume: CanonicalResume,
  jdText: string,
  atsResult: ATSScanOutput,
  config: any,
  passNumber: number
): Promise<{ resume: CanonicalResume; atsResult: ATSScanOutput; correctionOutput: ATSCorrectionOutput }> {
  // Filter critical and warning flags
  const actionableFlags = atsResult.flags.filter(f => f.severity === 'critical' || f.severity === 'warning');

  if (actionableFlags.length === 0) {
    console.log(`[Tailor] Pass ${passNumber}: No actionable flags, skipping correction`);
    return { resume: tailoredResume, atsResult, correctionOutput: { resume: tailoredResume, changesMade: [] } };
  }

  console.log(`[Tailor] Pass ${passNumber}: Running ATS correction for ${actionableFlags.length} flags...`);

  const prompt = await getStagePrompt(ownerId, 'ats_correction');

  // Build issues text for the prompt
  const issuesText = actionableFlags.map(f =>
    `- [${f.severity.toUpperCase()}] ${f.type}: ${f.message} (at: ${f.location})`
  ).join('\n');

  const filledPrompt = prompt.replace('{{issues}}', issuesText);

  const messages = buildStageMessages(tailoredResume, jdText, filledPrompt);

  // Try correction with error handling - if LLM fails, skip correction and continue with original
  let correctionOutput: ATSCorrectionOutput;
  let normalizedResume: CanonicalResume;
  let changesMade: string[] = [];

  try {
    console.log(`[Tailor] Pass ${passNumber}: Calling LLM (ats_correction)...`);
    correctionOutput = await callLLMWithJson<ATSCorrectionOutput>(messages, config, { temperature: 0.1, maxTokens: 4000 });
    console.log(`[Tailor] Pass ${passNumber}: LLM returned successfully`);

    // Normalize the corrected resume to ensure CanonicalResume format (LLM may return skills as Record instead of array)
    normalizedResume = normalizeCanonicalResume(correctionOutput.resume);

    // Ensure changesMade is an array (LLM may omit it)
    changesMade = Array.isArray(correctionOutput.changesMade) ? correctionOutput.changesMade : [];
    console.log(`[Tailor] Pass ${passNumber}: Correction made ${changesMade.length} changes`);
  } catch (correctionError) {
    console.warn(`[Tailor] Pass ${passNumber}: ATS correction failed, skipping: ${correctionError instanceof Error ? correctionError.message : String(correctionError)}`);
    normalizedResume = tailoredResume;
    changesMade = [];
  }

  // Re-scan after correction (or original if correction failed)
  const newAtsResult = await stage3ATSScan(ownerId, normalizedResume, jdText, config);
  console.log(`[Tailor] Pass ${passNumber}: Re-scan complete - format=${newAtsResult.formatScore}, keyword=${newAtsResult.keywordScore}, semantic=${newAtsResult.semanticScore}, overall=${newAtsResult.overallScore}`);

  return {
    resume: normalizedResume,
    atsResult: newAtsResult,
    correctionOutput: { resume: normalizedResume, changesMade },
  };
}

/**
 * Normalize resume to CanonicalResume format - handles LLM returning skills as Record<string, string[]> instead of array
 */
function normalizeCanonicalResume(resume: any): CanonicalResume {
  const normalized = { ...resume };

  // Ensure skills is an array of skill objects
  if (normalized.skills && !Array.isArray(normalized.skills)) {
    // Convert Record<string, string[]> to array
    const skillsArray: CanonicalResume['skills'] = [];
    for (const [category, skillNames] of Object.entries(normalized.skills)) {
      if (Array.isArray(skillNames)) {
        for (const name of skillNames) {
          skillsArray.push({ name, category, level: 'intermediate', evidence: '' });
        }
      }
    }
    normalized.skills = skillsArray;
  } else if (!normalized.skills) {
    normalized.skills = [];
  }

  // Ensure all array fields exist
  normalized.experience = normalized.experience || [];
  normalized.education = normalized.education || [];
  normalized.projects = normalized.projects || [];
  normalized.certifications = normalized.certifications || [];
  normalized.languages = normalized.languages || [];
  normalized.basics = normalized.basics || { name: '' };

  // Ensure experience entries have required fields
  normalized.experience = normalized.experience.map((exp: any) => ({
    company: exp.company || '',
    title: exp.title || '',
    location: exp.location || null,
    startDate: exp.startDate || null,
    endDate: exp.endDate || null,
    current: exp.current ?? false,
    description: exp.description || '',
    highlights: Array.isArray(exp.highlights) ? exp.highlights : [],
    technologies: Array.isArray(exp.technologies) ? exp.technologies : [],
    suggested_bullets: Array.isArray(exp.suggested_bullets) ? exp.suggested_bullets : undefined,
  }));

  return normalized as CanonicalResume;
}

/**
 * Extract canonical resume from original resume text using AI
 * (Replicated from resume.service.ts for async pipeline)
 */
async function extractCanonicalResume(
  config: LLMConfig,
  resumeText: string,
  jobDescription?: string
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
${jobDescription ? `JOB DESCRIPTION (for context on relevant skills):
---
${jobDescription}
---
` : ''}
Extract the canonical resume JSON.`;

  const messages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  console.log(`[Tailor] Extracting canonical resume: Calling LLM...`);
  const result = await callLLMWithJson<CanonicalResume>(messages, config, { temperature: 0.1, maxTokens: 4000 });
  console.log(`[Tailor] Extracting canonical resume: LLM returned successfully`);
  return applyCanonicalResumeDefaults(result);
}

/**
 * Background implementation for resume tailoring (multi-stage)
 * Returns TailoredResumeResponse compatible with synchronous tailorResume
 */
async function tailorResumeImpl(input: TailorResumeJobInput): Promise<TailoredResumeResponse> {
  const { baseResumeId, jobId, jdText, ownerId, runId } = input;

  console.log(`[Tailor] Starting run ${runId} for ${baseResumeId} -> ${jobId || 'freeform'}`);

  // Get base resume content
  const { resume: baseResume, fromPersona, resumeName, source } = await getBaseResumeContent(ownerId, baseResumeId);

  // Get job description
  const { jdText: resolvedJd, jobTitle, company, jobId: resolvedJobId } = await getJobDescription(ownerId, jobId, jdText);

  // If source is 'original', extract canonical resume from OriginalDocument
  let workingResume: CanonicalResume;
  if (source === 'original') {
    const originalDoc = await OriginalDocument.findOne({ _id: baseResumeId, ownerId, deletedAt: { $exists: false } }).lean();
    if (!originalDoc || !originalDoc.extractedText) {
      throw new Error('Original resume not found or text not extracted');
    }
    console.log(`[Tailor] Extracting canonical resume from original document...`);
    const config = await getLLMConfig(ownerId, 'cv_tailor');
    workingResume = await extractCanonicalResume(config, originalDoc.extractedText, resolvedJd);
    console.log(`[Tailor] Canonical resume extracted`);
  } else {
    workingResume = baseResume;
  }

  // If using persona as base, merge persona experience into base
  if (fromPersona) {
    const persona = await Persona.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) }).lean();
    if (persona?.resumeContent) {
      const personaResume = persona.resumeContent as PersonaCanonicalResume;
      const { mergedExperience } = mergePersonaExperience(workingResume.experience, personaResume.experience);
      workingResume = { ...workingResume, experience: mergedExperience };
      console.log(`[Tailor] Merged persona experience (${mergedExperience.length} roles)`);
    }
  }

  // Get LLM config for cv_tailor feature
  const config = await getLLMConfig(ownerId, 'cv_tailor');

  // Check if multi-stage is enabled
  const multiStage = await getSetting(ownerId, SETTING_KEYS.CV_TAILOR_MULTI_STAGE);
  const useMultiStage = multiStage === 'true';

  // Check if ATS correction is enabled
  const atsCorrectionSetting = await getSetting(ownerId, SETTING_KEYS.CV_TAILOR_ATS_CORRECTION);
  const useATSCorrection = atsCorrectionSetting === 'true';

  let finalResume = workingResume;
  let analyzeResult: AnalyzeOutput | null = null;
  let rewriteOutput: TailoredResumeOutput | null = null;
  let atsResult: ATSScanOutput | null = null;
  const corrections: Array<{ pass: number; atsResult: ATSScanOutput; changesMade: string[] }> = [];

  if (useMultiStage) {
    // Stage 1: Analyze
    console.log(`[Tailor] Stage 1: Analyzing fit and finding missing keywords...`);
    try {
      analyzeResult = await stage1Analyze(ownerId, workingResume, resolvedJd, config);
      console.log(`[Tailor] Stage 1 complete: fitScore=${analyzeResult.fitScore}, missingKeywords=${analyzeResult.missingKeywords.length}`);
    } catch (e) {
      console.error(`[Tailor] Stage 1 FAILED:`, e instanceof Error ? e.message : String(e));
      throw e;
    }

    // Stage 2: Rewrite with missing keywords
    console.log(`[Tailor] Stage 2: Rewriting experience with XYZ formula...`);
    try {
      rewriteOutput = await stage2Rewrite(ownerId, workingResume, resolvedJd, analyzeResult.missingKeywords, config);
      const { resume: tailoredResume, suggestedBullets } = applyTailoredOutput(workingResume, rewriteOutput);
      finalResume = tailoredResume;
      console.log(`[Tailor] Stage 2 complete: experience entries=${finalResume.experience.length}, skills categories=${Object.keys(finalResume.skills).length}`);
    } catch (e) {
      console.error(`[Tailor] Stage 2 FAILED:`, e instanceof Error ? e.message : String(e));
      throw e;
    }

    // Stage 3: ATS Scan (initial)
    console.log(`[Tailor] Stage 3: Running ATS scan (pass 1)...`);
    try {
      atsResult = await stage3ATSScan(ownerId, finalResume, resolvedJd, config);
      console.log(`[Tailor] Stage 3 complete: format=${atsResult.formatScore}, keyword=${atsResult.keywordScore}, semantic=${atsResult.semanticScore}, overall=${atsResult.overallScore}, flags=${atsResult.flags.length}`);
    } catch (e) {
      console.error(`[Tailor] Stage 3 FAILED:`, e instanceof Error ? e.message : String(e));
      throw e;
    }

    // Add ATS recommendations to suggested bullets for user awareness
    if ((atsResult.recommendations?.length ?? 0) > 0) {
      console.log(`[Tailor] ATS Recommendations:`, atsResult.recommendations);
    }

    // Stage 4: ATS Correction Pass (max 2 passes total = 1 correction pass after initial scan)
    if (useATSCorrection) {
      const maxPasses = 2; // Initial scan + 1 correction = 2 total
      let currentResume = finalResume;
      let currentAtsResult = atsResult;

      for (let pass = 1; pass < maxPasses; pass++) {
        try {
          const correctionResult = await stage4ATSCorrection(ownerId, currentResume, resolvedJd, currentAtsResult, config, pass + 1);

          corrections.push({
            pass: pass + 1,
            atsResult: correctionResult.atsResult,
            changesMade: correctionResult.correctionOutput.changesMade,
          });

          // Check if correction improved the score significantly
          const improvement = correctionResult.atsResult.overallScore - currentAtsResult.overallScore;
          console.log(`[Tailor] Pass ${pass + 1}: Overall score ${currentAtsResult.overallScore} -> ${correctionResult.atsResult.overallScore} (${improvement >= 0 ? '+' : ''}${improvement})`);

          // If no critical/warning flags remain, or improvement is negligible, stop
          const remainingCriticalFlags = correctionResult.atsResult.flags.filter(f => f.severity === 'critical' || f.severity === 'warning').length;
          if (remainingCriticalFlags === 0 || improvement < 1) {
            console.log(`[Tailor] Stopping correction passes: ${remainingCriticalFlags} critical/warning flags remain, improvement=${improvement}`);
            break;
          }

          currentResume = correctionResult.resume;
          currentAtsResult = correctionResult.atsResult;
        } catch (e) {
          console.error(`[Tailor] Pass ${pass + 1} FAILED:`, e instanceof Error ? e.message : String(e));
          // Continue with current resume if correction fails
          break;
        }
      }

      finalResume = currentResume;
      atsResult = currentAtsResult;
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
    parentId: (baseResumeId === 'persona' || source === 'original') ? undefined : new mongoose.Types.ObjectId(baseResumeId),
    originalDocumentId: source === 'original' ? new mongoose.Types.ObjectId(baseResumeId) : undefined,
    jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : undefined,
    template: 'ATS Standard',
    pageFormat: 'A4',
    jsonData: finalResume,
    suggestedBullets: finalResume.experience
      .map((exp, idx) => exp.suggested_bullets ? { experienceIndex: idx, bullets: exp.suggested_bullets } : null)
      .filter(Boolean) as Array<{ experienceIndex: number; bullets: string[] }>,
  });

  console.log(`[Tailor] Completed run ${runId}, created resume ${tailoredDoc._id}`);

  // Get the default template to use for the generated document
  let templateDoc = await ResumeTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId), isDefault: true });
  if (!templateDoc) {
    templateDoc = await ResumeTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId), isSystem: true });
  }
  if (!templateDoc) {
    // Fallback to first available template
    templateDoc = await ResumeTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) });
  }

  // Compute changes/diff between workingResume and finalResume
  const changes: TailoredResumeResponse['changes'] = [];
  const warnings: string[] = [];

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

  // Compare skills
  const origSkillNames = new Set(workingResume.skills.map(s => s.name.toLowerCase()));
  for (const skill of finalResume.skills) {
    if (!origSkillNames.has(skill.name.toLowerCase())) {
      changes.push({
        section: 'skills',
        field: skill.name,
        proposed: skill.name,
        reason: `Added skill for job: ${skill.category || 'General'}`,
        isNew: true,
      });
    }
  }

  // Add ATS warnings if any
  if (atsResult && atsResult.flags.length > 0) {
    for (const flag of atsResult.flags) {
      if (flag.severity === 'critical' || flag.severity === 'warning') {
        warnings.push(`[ATS] ${flag.type}: ${flag.message} (${flag.location})`);
      }
    }
  }

  // Always create GeneratedDocument for frontend compatibility
  let generatedDocumentId: string;
  let fallbackTemplate: typeof templateDoc | null = null;

  // Ensure default templates exist before trying to find one
  await ensureDefaultTemplates(ownerId);

  if (templateDoc && resolvedJobId && resolvedJobId !== 'freeform') {
    const generated = await GeneratedDocument.create({
      ownerId: new mongoose.Types.ObjectId(ownerId),
      jobId: new mongoose.Types.ObjectId(resolvedJobId),
      originalResumeId: source === 'original' ? new mongoose.Types.ObjectId(baseResumeId) : new mongoose.Types.ObjectId(tailoredDoc._id),
      matchReportId: undefined,
      type: 'resume',
      status: 'draft',
      canonicalContent: finalResume,
      templateId: templateDoc._id,
      templateName: templateDoc.name,
    });
    generatedDocumentId = generated._id.toString();
    console.log(`[Tailor] Created GeneratedDocument ${generatedDocumentId}`);
  } else {
    // Create GeneratedDocument anyway with template fallback
    fallbackTemplate = templateDoc || await ResumeTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId), isSystem: true });
    const generated = await GeneratedDocument.create({
      ownerId: new mongoose.Types.ObjectId(ownerId),
      jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : new mongoose.Types.ObjectId(),
      originalResumeId: source === 'original' ? new mongoose.Types.ObjectId(baseResumeId) : new mongoose.Types.ObjectId(tailoredDoc._id),
      matchReportId: undefined,
      type: 'resume',
      status: 'draft',
      canonicalContent: finalResume,
      templateId: fallbackTemplate?._id,
      templateName: fallbackTemplate?.name || 'ATS Standard',
    });
    generatedDocumentId = generated._id.toString();
    console.log(`[Tailor] Created GeneratedDocument (fallback) ${generatedDocumentId}`);
  }

  // Build HTML preview from template (if not already built)
  let htmlPreview = '';
  const templateForPreview = templateDoc || fallbackTemplate;
  if (templateForPreview) {
    htmlPreview = buildHtml(templateForPreview, finalResume);
  }

  // Build stages object for response
  const stages: TailoredResumeResponse['stages'] = {
    analyze: analyzeResult || undefined,
    rewrite: rewriteOutput || undefined,
    ats: atsResult || undefined,
    corrections: corrections.length > 0 ? corrections.map(c => ({
      pass: c.pass,
      atsResult: c.atsResult,
      changesMade: c.changesMade,
    })) : undefined,
  };

  // Return full TailoredResumeResponse structure
  return {
    canonicalResume: finalResume,
    originalCanonicalResume: workingResume,
    htmlPreview,
    changes,
    warnings,
    generatedDocumentId,
    autoScore: undefined,
    tracerLinks: {},
    stages: stages.analyze || stages.rewrite || stages.ats ? stages : undefined,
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
  return isScopeInFlight('tailor_resume', scopeKey, ownerId);
}