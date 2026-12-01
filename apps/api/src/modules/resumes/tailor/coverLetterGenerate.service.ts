import mongoose from 'mongoose';
import { CoverLetter, GeneratedDocument, CoverLetterTemplate, type CoverLetterDoc, type CanonicalCoverLetter } from '../resume.model';
import { Resume, type CanonicalResume } from '../resume.model';
import { ensureDefaultTemplates } from '../resume.service';
import { Persona, type PersonaDoc } from '../../persona/persona.model';
import { Job, type JobDoc } from '../../jobs/job.model';
import { OriginalDocument, type OriginalDocumentDoc } from '../../documents/document.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_KEYS } from '../../settings/settings.model';
import { launchBackgroundJob, isScopeInFlight } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMFeature, type LLMConfig } from '../../../modules/ai/llm/llmClient';
import { resolveVoiceInstruction } from '../../settings/settings.service';
import { fence } from './promptUtils';
import { CanonicalResumeSchema } from '@jobnavigator/shared';

/** Cover letter output schema (matches remote) */
export interface CoverLetterOutput {
  greeting: string;
  body_paragraphs: string[];
  closing: string;
  signature: string;
}

/** Voice preset */
export interface VoicePreset {
  id: string;
  instruction: string;
}

/** Cover letter generation input for background job */
export interface GenerateCoverLetterJobInput {
  resumeId: string; // Resume ID or "persona"
  jobId?: string;
  jdText?: string;
  voiceId?: string;
  length: 'concise' | 'standard' | 'detailed';
  ownerId: string;
  runId: string;
  // Additional fields from UI
  recipientName?: string;
  recipientTitle?: string;
  companyAddress?: string;
  instructions?: string;
  matchReportId?: string;
}

/** Length instructions */
const LENGTH_INSTRUCTIONS: Record<'concise' | 'standard' | 'detailed', string> = {
  concise: 'Keep the letter concise (~200 words). Be direct and impactful.',
  standard: 'Write a standard-length cover letter (~300 words). Balance detail with brevity.',
  detailed: 'Write a detailed cover letter (~400 words). Include specific examples and depth.',
};

/**
 * Get the base resume content (from OriginalDocument, Resume, or Persona)
 * Returns { resume, fromPersona, resumeName, source }
 * source: 'original' | 'resume' | 'persona'
 */
async function getBaseResumeContent(
  ownerId: string,
  resumeId: string
): Promise<{ resume: CanonicalResume; fromPersona: boolean; resumeName: string; source: 'original' | 'resume' | 'persona' }> {
  if (resumeId === 'persona') {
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

  // Check OriginalDocument first (where uploaded resumes live)
  const originalDoc = await OriginalDocument.findOne({ _id: resumeId, ownerId, deletedAt: { $exists: false } }).lean();
  if (originalDoc && originalDoc.extractedText) {
    // Extract canonical resume from original document text
    const config = await getLLMConfig(ownerId, 'cv_tailor');
    const canonicalResume = await extractCanonicalResume(config, originalDoc.extractedText);
    return {
      resume: canonicalResume,
      fromPersona: false,
      resumeName: originalDoc.originalFilename,
      source: 'original',
    };
  }

  // Fall back to Resume collection (tailored/base resumes)
  const resume = await Resume.findOne({ _id: resumeId, ownerId }).lean();
  if (!resume) {
    throw new Error('Base resume not found');
  }
  return {
    resume: resume.jsonData as CanonicalResume,
    fromPersona: false,
    resumeName: resume.name,
    source: 'resume',
  };
}

/**
 * Extract canonical resume from original resume text using AI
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

  const result = await callLLMWithJson<CanonicalResume>(messages, config, { temperature: 0.1, maxTokens: 4000 });
  return applyCanonicalResumeDefaults(result);
}

function applyCanonicalResumeDefaults(resume: Partial<CanonicalResume>): CanonicalResume {
  return {
    basics: {
      name: resume.basics?.name || '',
      email: resume.basics?.email,
      phone: resume.basics?.phone,
      location: resume.basics?.location,
      linkedin: resume.basics?.linkedin,
      github: resume.basics?.github,
      website: resume.basics?.website,
      summary: resume.basics?.summary,
    },
    skills: resume.skills || [],
    experience: resume.experience || [],
    education: resume.education || [],
    projects: resume.projects || [],
    certifications: resume.certifications || [],
    languages: resume.languages || [],
  };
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

  const text = job.description || '';
  return { jdText: text, jobTitle: job.title, jobId: job._id.toString() };
}

/**
 * Get configurable prompt for cover letter generation
 */
async function getCoverLetterPrompt(ownerId: string): Promise<string> {
  const customPrompt = await getSetting(ownerId, SETTING_KEYS.COVER_LETTER_PROMPT);
  if (customPrompt) return customPrompt;

  // Default prompt (matches remote with placeholders)
  return `You are a career coach writing a tailored cover letter.
Use the canonical resume (factual) and the job description to write a letter for the specific job.
Reference the actual role, company, and supported accomplishments from the resume.
Do NOT invent a hiring manager name, fake achievements, or unsupported claims.

Voice instruction: {voice_instruction}
Length instruction: {length_instruction}

Return ONLY valid JSON with this schema:
{
  "greeting": "string",
  "body_paragraphs": ["string", "string"],
  "closing": "string",
  "signature": "string"
}`;
}

/**
 * Build the LLM messages for cover letter generation with prompt caching
 * Following remote pattern: cached prefix = resume + preferences + schema
 * suffix = JD + voice_instruction + length_instruction
 */
function buildCoverLetterMessages(
  baseResume: CanonicalResume,
  jdText: string,
  prompt: string,
  voiceInstruction: string,
  lengthInstruction: string,
  preferences?: { roleValues?: string; companyValues?: string; keyAchievements?: string[]; customNotes?: string }
): { messages: LLMMessage[]; cachedPrefix?: string } {
  const resumeJson = JSON.stringify(baseResume, null, 2);
  const preferencesJson = preferences ? JSON.stringify(preferences, null, 2) : '{}';
  const fencedJd = fence(jdText.slice(0, 6000), 'JOB POSTING');

  // Cached prefix (stable per resume): resume + preferences + schema
  const cachedPrefix = `BASE RESUME:\n${resumeJson}\n\nPERSONA PREFERENCES:\n${preferencesJson}\n\nSCHEMA:\nReturn ONLY valid JSON with this schema:\n{\n  "greeting": "string",\n  "body_paragraphs": ["string", "string"],\n  "closing": "string",\n  "signature": "string"\n}`;

  // Suffix (varies per job): JD + voice + length
  const suffix = `${fencedJd}\n\nVOICE INSTRUCTION:\n${voiceInstruction}\n\nLENGTH INSTRUCTION:\n${lengthInstruction}`;

  // Full user message combines both
  const userContent = `${cachedPrefix}\n\n${suffix}`;

  const messages: LLMMessage[] = [
    { role: 'system', content: prompt.replace('{voice_instruction}', voiceInstruction).replace('{length_instruction}', lengthInstruction) },
    { role: 'user', content: userContent },
  ];

  return { messages, cachedPrefix };
}

/**
 * Convert cover letter output to canonical format
 */
function convertToCanonicalCoverLetter(
  output: CoverLetterOutput,
  baseResume: CanonicalResume,
  jobTitle?: string,
  company?: string
): CanonicalCoverLetter {
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  return {
    header: {
      senderName: baseResume.basics.name,
      senderEmail: baseResume.basics.email || '',
      senderPhone: baseResume.basics.phone,
      senderLocation: baseResume.basics.location,
      recipientName: undefined,
      recipientTitle: undefined,
      companyName: company || jobTitle || 'the company',
      companyAddress: undefined,
      date: today,
    },
    salutation: output.greeting,
    body: output.body_paragraphs,
    closing: output.closing,
    signature: output.signature,
    tone: 'professional', // Will be overridden by voice preset
    length: 'standard', // Will be overridden by length option
  };
}

/**
 * Background implementation for cover letter generation
 */
async function generateCoverLetterImpl(input: GenerateCoverLetterJobInput): Promise<{ coverLetterId: string; generatedDocumentId: string }> {
  const { resumeId, jobId, jdText, voiceId, length, ownerId, runId, recipientName, recipientTitle, companyAddress, instructions, matchReportId } = input;

  console.log(`[CoverLetter] Starting run ${runId} for ${resumeId} -> ${jobId || 'freeform'}`);

  // Get base resume content
  const { resume: baseResume, fromPersona, resumeName, source } = await getBaseResumeContent(ownerId, resumeId);
  console.log(`[CoverLetter] Resume source: ${source}`);

  // Get job description
  const { jdText: resolvedJd, jobTitle, company, jobId: resolvedJobId } = await getJobDescription(ownerId, jobId, jdText);

  // Get voice instruction
  const { voiceId: resolvedVoiceId, instruction: voiceInstruction } = await resolveVoiceInstruction(ownerId, voiceId ?? null);

  // Get length instruction
  const lengthInstruction = LENGTH_INSTRUCTIONS[length];

  // Get persona preferences for cover letter context
  let preferences: { roleValues?: string; companyValues?: string; keyAchievements?: string[]; customNotes?: string } | undefined;
  if (fromPersona) {
    const persona = await Persona.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) }).lean();
    if (persona?.preferences) {
      preferences = persona.preferences as any;
    }
  }

  // Add user instructions to preferences if provided
  if (instructions) {
    preferences = preferences || {};
    preferences.customNotes = instructions;
  }

  // Get configurable prompt
  const prompt = await getCoverLetterPrompt(ownerId);

  // Build messages with prompt caching
  const { messages, cachedPrefix } = buildCoverLetterMessages(
    baseResume,
    resolvedJd,
    prompt,
    voiceInstruction,
    lengthInstruction,
    preferences
  );

  // Get LLM config for cover_letter feature
  const config = await getLLMConfig(ownerId, 'cover_letter');

  // Call LLM with two-attempt JSON parsing (with cachedPrefix for Claude API)
  const output = await callLLMWithJson<CoverLetterOutput>(messages, config, {
    temperature: 0.3,
    maxTokens: 3000,
    cachedPrefix,
  });

  // Convert to canonical format
  const canonicalCoverLetter = convertToCanonicalCoverLetter(output, baseResume, jobTitle, company);
  // Validate tone is one of the allowed values
  const validTones = ['professional', 'enthusiastic', 'confident', 'conversational'] as const;
  const tone = validTones.includes(resolvedVoiceId as any) ? resolvedVoiceId : 'professional';
  canonicalCoverLetter.tone = tone as CanonicalCoverLetter['tone'];
  canonicalCoverLetter.length = length;

  // Set recipient details from UI input
  if (recipientName) canonicalCoverLetter.header.recipientName = recipientName;
  if (recipientTitle) canonicalCoverLetter.header.recipientTitle = recipientTitle;
  if (companyAddress) canonicalCoverLetter.header.companyAddress = companyAddress;

  // Create new CoverLetter document
  // If source is 'original', resumeId is an OriginalDocument ID, not a Resume ID
  const coverLetterResumeId = source === 'resume' ? new mongoose.Types.ObjectId(resumeId) : undefined;
  const coverLetterDoc = await CoverLetter.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    name: `Cover Letter: ${resumeName} for ${jobTitle || company || 'Custom Job'}`,
    jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : undefined,
    resumeId: coverLetterResumeId,
    fromPersona,
    template: 'Professional Standard',
    pageFormat: 'A4',
    jsonData: canonicalCoverLetter,
    voice: resolvedVoiceId,
    length,
  });

  console.log(`[CoverLetter] Completed run ${runId}, created cover letter ${coverLetterDoc._id}`);

  // Create GeneratedDocument entry for frontend compatibility
  await ensureDefaultTemplates(ownerId);

  let templateDoc = await CoverLetterTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId), isDefault: true });
  if (!templateDoc) {
    templateDoc = await CoverLetterTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId), isSystem: true });
  }
  if (!templateDoc) {
    templateDoc = await CoverLetterTemplate.findOne({ ownerId: new mongoose.Types.ObjectId(ownerId) });
  }

  let generatedDocumentId: string;
  if (templateDoc) {
    const generated = await GeneratedDocument.create({
      ownerId: new mongoose.Types.ObjectId(ownerId),
      jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : undefined,
      originalResumeId: source === 'original' ? new mongoose.Types.ObjectId(resumeId) : new mongoose.Types.ObjectId(coverLetterDoc._id),
      matchReportId: matchReportId ? new mongoose.Types.ObjectId(matchReportId) : undefined,
      type: 'cover-letter',
      status: 'draft',
      canonicalContent: canonicalCoverLetter,
      templateId: templateDoc._id,
      templateName: templateDoc.name,
    });
    generatedDocumentId = generated._id.toString();
    console.log(`[CoverLetter] Created GeneratedDocument ${generatedDocumentId}`);
  } else {
    generatedDocumentId = coverLetterDoc._id.toString();
  }

  return { coverLetterId: coverLetterDoc._id.toString(), generatedDocumentId };
}

/**
 * Launch background cover letter generation job
 * Returns runId immediately (202 pattern)
 */
export async function launchGenerateCoverLetter(params: {
  resumeId: string;
  jobId?: string;
  jdText?: string;
  voiceId?: string;
  length: 'concise' | 'standard' | 'detailed';
  ownerId: string;
  recipientName?: string;
  recipientTitle?: string;
  companyAddress?: string;
  instructions?: string;
  matchReportId?: string;
}): Promise<{ runId: string; deduplicated: boolean }> {
  const scopeKey = `${params.resumeId}:${params.jobId || 'freeform'}:${params.voiceId || 'default'}:${params.length}`;

  return launchBackgroundJob({
    jobType: 'generate_cover_letter',
    scopeKey,
    ownerId: params.ownerId,
    targetJobId: params.jobId,
    meta: { resumeId: params.resumeId, voiceId: params.voiceId, length: params.length },
    func: generateCoverLetterImpl,
    funcArgs: {
      resumeId: params.resumeId,
      jobId: params.jobId,
      jdText: params.jdText,
      voiceId: params.voiceId,
      length: params.length,
      ownerId: params.ownerId,
      runId: '',
      recipientName: params.recipientName,
      recipientTitle: params.recipientTitle,
      companyAddress: params.companyAddress,
      instructions: params.instructions,
      matchReportId: params.matchReportId,
    },
  });
}

/**
 * Get generation status (check if in-flight)
 */
export function isGeneratingInFlight(ownerId: string, resumeId: string, jobId?: string, voiceId?: string, length?: string): boolean {
  const scopeKey = `${resumeId}:${jobId || 'freeform'}:${voiceId || 'default'}:${length || 'standard'}`;
  return isScopeInFlight('generate_cover_letter', scopeKey, ownerId);
}