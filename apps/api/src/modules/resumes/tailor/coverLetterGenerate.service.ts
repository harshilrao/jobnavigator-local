import mongoose from 'mongoose';
import { CoverLetter, type CoverLetterDoc, type CanonicalCoverLetter } from '../resume.model';
import { Resume, type CanonicalResume } from '../resume.model';
import { Persona, type PersonaDoc } from '../../persona/persona.model';
import { Job, type JobDoc } from '../../jobs/job.model';
import { getSetting } from '../../settings/settings.service';
import { SETTING_KEYS } from '../../settings/settings.model';
import { launchBackgroundJob } from '../../jobs/monitor';
import { callLLMWithJson, getLLMConfig, type LLMMessage, type LLMFeature } from '../../ai/llm';
import { resolveVoiceInstruction } from '../../settings/settings.service';
import { fence } from './promptUtils';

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
}

/** Length instructions */
const LENGTH_INSTRUCTIONS: Record<'concise' | 'standard' | 'detailed', string> = {
  concise: 'Keep the letter concise (~200 words). Be direct and impactful.',
  standard: 'Write a standard-length cover letter (~300 words). Balance detail with brevity.',
  detailed: 'Write a detailed cover letter (~400 words). Include specific examples and depth.',
};

/**
 * Get the base resume content (either from Resume or Persona)
 */
async function getBaseResumeContent(
  ownerId: string,
  resumeId: string
): Promise<{ resume: CanonicalResume; fromPersona: boolean; resumeName: string }> {
  if (resumeId === 'persona') {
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

  const resume = await Resume.findOne({ _id: resumeId, ownerId }).lean();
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
async function generateCoverLetterImpl(input: GenerateCoverLetterJobInput): Promise<{ coverLetterId: string }> {
  const { resumeId, jobId, jdText, voiceId, length, ownerId, runId } = input;

  console.log(`[CoverLetter] Starting run ${runId} for ${resumeId} -> ${jobId || 'freeform'}`);

  // Get base resume content
  const { resume: baseResume, fromPersona, resumeName } = await getBaseResumeContent(ownerId, resumeId);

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

  // Create new CoverLetter document
  const coverLetterDoc = await CoverLetter.create({
    ownerId: new mongoose.Types.ObjectId(ownerId),
    name: `Cover Letter: ${resumeName} for ${jobTitle || company || 'Custom Job'}`,
    jobId: resolvedJobId && resolvedJobId !== 'freeform' ? new mongoose.Types.ObjectId(resolvedJobId) : undefined,
    resumeId: resumeId === 'persona' ? undefined : new mongoose.Types.ObjectId(resumeId),
    fromPersona,
    template: 'Professional Standard',
    pageFormat: 'A4',
    jsonData: canonicalCoverLetter,
    voice: resolvedVoiceId,
    length,
  });

  console.log(`[CoverLetter] Completed run ${runId}, created cover letter ${coverLetterDoc._id}`);

  return { coverLetterId: coverLetterDoc._id.toString() };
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
    },
  });
}

/**
 * Get generation status (check if in-flight)
 */
export function isGeneratingInFlight(ownerId: string, resumeId: string, jobId?: string, voiceId?: string, length?: string): boolean {
  const scopeKey = `${resumeId}:${jobId || 'freeform'}:${voiceId || 'default'}:${length || 'standard'}`;
  return require('../../jobs/monitor').isScopeInFlight('generate_cover_letter', scopeKey, ownerId);
}