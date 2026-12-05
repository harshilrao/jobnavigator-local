import mongoose, { type Document, type Model, Schema } from 'mongoose';

/** Setting document - per-account key-value store */
export interface SettingDoc extends Document {
  accountId: mongoose.Types.ObjectId | null; // null = global default
  key: string;
  value: string;
  createdAt: Date;
  updatedAt: Date;
}

const settingSchema = new Schema<SettingDoc>(
  {
    accountId: { type: Schema.Types.ObjectId, ref: 'User', index: true, default: null },
    key: { type: String, required: true, maxlength: 200 },
    value: { type: String, default: '' },
  },
  { timestamps: true }
);

settingSchema.index({ accountId: 1, key: 1 }, { unique: true });

export const Setting: Model<SettingDoc> =
  mongoose.models.Setting ?? mongoose.model<SettingDoc>('Setting', settingSchema);

/** Setting keys used by the application */
export const SETTING_KEYS = {
  // LLM Provider settings (primary)
  LLM_PROVIDER: 'llm_provider',
  LLM_MODEL: 'llm_model',
  LLM_EFFORT: 'llm_effort',

  // Fallback LLM settings
  LLM_FALLBACK_PROVIDER: 'llm_fallback_provider',
  LLM_FALLBACK_MODEL: 'llm_fallback_model',
  LLM_FALLBACK_EFFORT: 'llm_fallback_effort',

  // Feature-specific LLM settings (prefix: feature_)
  // cv_tailor, cover_letter, email, autofill, pdf

  // Prompt templates
  CV_TAILOR_PROMPT: 'cv_tailor_prompt',
  PERSONA_TAILOR_PROMPT: 'persona_tailor_prompt',
  COVER_LETTER_PROMPT: 'cover_letter_prompt',
  COVER_LETTER_VOICE_PRESETS: 'cover_letter_voice_presets',
  COVER_LETTER_DEFAULT_VOICE: 'cover_letter_default_voice',

  // Multi-stage tailoring prompts (your custom prompts)
  CV_TAILOR_ANALYZE_PROMPT: 'cv_tailor_analyze_prompt',
  CV_TAILOR_REWRITE_PROMPT: 'cv_tailor_rewrite_prompt',
  CV_TAILOR_ATS_PROMPT: 'cv_tailor_ats_prompt',
  CV_TAILOR_ATS_CORRECTION_PROMPT: 'cv_tailor_ats_correction_prompt',
  CV_TAILOR_MULTI_STAGE: 'cv_tailor_multi_stage', // 'true' | 'false'
  CV_TAILOR_ATS_CORRECTION: 'cv_tailor_ats_correction', // 'true' | 'false'

  // Tailoring behavior
  TAILOR_AUTO_QUICK_SCORE: 'tailor_auto_quick_score', // 'off' | 'light' | 'full'

  // Tracer links
  TRACER_LINKS_ENABLED: 'tracer_links_enabled',
  TRACER_LINKS_BASE_URL: 'tracer_links_base_url',
  TRACER_LINKS_URL_STYLE: 'tracer_links_url_style', // 'path' | 'param' | 'path_jobid' | 'param_jobid'

  // Default templates
  RESUME_TEMPLATE: 'resume_template',
  RESUME_LAST_TEMPLATE: 'resume_last_template',
  COVER_LETTER_TEMPLATE: 'cover_letter_template',
  COVER_LETTER_LAST_TEMPLATE: 'cover_letter_last_template',

  // Other
  MAX_CONCURRENT_TAILORING: 'tailoring_max_concurrent',
} as const;

export type SettingKey = typeof SETTING_KEYS[keyof typeof SETTING_KEYS];

/** Default values for settings */
export const SETTING_DEFAULTS: Record<SettingKey, string> = {
  [SETTING_KEYS.LLM_PROVIDER]: 'ollama',
  [SETTING_KEYS.LLM_MODEL]: 'qwen2.5:3b',
  [SETTING_KEYS.LLM_EFFORT]: '',
  [SETTING_KEYS.LLM_FALLBACK_PROVIDER]: '',
  [SETTING_KEYS.LLM_FALLBACK_MODEL]: '',
  [SETTING_KEYS.LLM_FALLBACK_EFFORT]: '',
  [SETTING_KEYS.CV_TAILOR_PROMPT]: '',
  [SETTING_KEYS.PERSONA_TAILOR_PROMPT]: '',
  [SETTING_KEYS.COVER_LETTER_PROMPT]: '',
  [SETTING_KEYS.COVER_LETTER_VOICE_PRESETS]: JSON.stringify([
    { id: 'professional', instruction: 'Professional, concise, concrete. No corporate filler.' },
    { id: 'enthusiastic', instruction: 'Enthusiastic and energetic, showing genuine excitement for the role.' },
    { id: 'confident', instruction: 'Confident and direct, highlighting achievements with authority.' },
    { id: 'conversational', instruction: 'Warm and conversational, like writing to a colleague.' },
  ]),
  [SETTING_KEYS.COVER_LETTER_DEFAULT_VOICE]: 'professional',
  [SETTING_KEYS.TAILOR_AUTO_QUICK_SCORE]: 'light',
  [SETTING_KEYS.TRACER_LINKS_ENABLED]: 'false',
  [SETTING_KEYS.TRACER_LINKS_BASE_URL]: '',
  [SETTING_KEYS.TRACER_LINKS_URL_STYLE]: 'path',
  [SETTING_KEYS.RESUME_TEMPLATE]: 'last_selected',
  [SETTING_KEYS.RESUME_LAST_TEMPLATE]: '',
  [SETTING_KEYS.COVER_LETTER_TEMPLATE]: 'last_selected',
  [SETTING_KEYS.COVER_LETTER_LAST_TEMPLATE]: '',
  [SETTING_KEYS.MAX_CONCURRENT_TAILORING]: '2',
  // Multi-stage tailoring prompts (user's custom prompts)
  [SETTING_KEYS.CV_TAILOR_ANALYZE_PROMPT]: `I'm going to paste my resume and a job description. Rate my fit for this role out of 10 and identify the top 5 critical keywords from the job description that are missing from my resume. For each missing keyword, explain why it matters for this specific role.

Return ONLY valid JSON with this schema:
{
  "fitScore": number,
  "missingKeywords": [
    { "keyword": "string", "reason": "string" }
  ],
  "analysis": "string"
}`,
  [SETTING_KEYS.CV_TAILOR_REWRITE_PROMPT]: `Rewrite my experience section using relevant keywords that are supported by the base resume. Structure every bullet point using Google's XYZ formula: Accomplished [X], as measured by [Y], by doing [Z]. Maintain my authentic experience — do not fabricate achievements. If a bullet point doesn't have a clear metric, use scope, frequency, or qualitative improvement instead.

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
  [SETTING_KEYS.CV_TAILOR_ATS_PROMPT]: `Act as a strict Applicant Tracking System bot. Aggressively scan my updated resume against the original job description. Flag anything that would get me rejected: missing keywords, formatting issues, inconsistent date formats, vague bullet points, or anything that doesn't align with the job requirements. Be harsh — I want to fix everything before I submit.

Return ONLY valid JSON with this exact schema (no extra fields, no markdown, no code fences):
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
- type: "missing_keyword" | "formatting" | "date_format" | "vague_bullet" | "alignment"
- severity: "critical" | "warning" | "info"

Scores are 0-100 integers. overallScore = weighted average (format 20%, keyword 40%, semantic 40%).`,
  [SETTING_KEYS.CV_TAILOR_ATS_CORRECTION_PROMPT]: `You are an expert resume editor. Fix the following ATS issues in the resume while maintaining authenticity. Do NOT invent experience, skills, or facts not present in the original resume.

ISSUES TO FIX:
{{issues}}

Return ONLY valid JSON with this exact schema (no extra fields, no markdown, no code fences):
{
  "resume": {
    "basics": { "name": "", "email": "", "phone": "", "location": "", "linkedin": "", "github": "", "website": "", "summary": "" },
    "skills": [{ "name": "", "category": "", "level": "intermediate", "evidence": "" }],
    "experience": [{ "company": "", "title": "", "location": "", "startDate": "", "endDate": "", "current": false, "description": "", "highlights": [], "technologies": [] }],
    "education": [{ "institution": "", "degree": "", "fieldOfStudy": "", "location": "", "startDate": "", "endDate": "", "gpa": "", "highlights": [] }],
    "projects": [{ "name": "", "description": "", "highlights": [], "technologies": [], "url": "" }],
    "certifications": [{ "name": "", "issuer": "", "date": "", "url": "" }],
    "languages": [{ "language": "", "proficiency": "native" }]
  },
  "changesMade": ["string"]
}

All fields are required. Use empty strings/arrays for missing data. levels: "beginner" | "intermediate" | "advanced" | "expert". proficiency: "native" | "fluent" | "conversational" | "basic". endDate: ISO date or "present". current: boolean.`,
  [SETTING_KEYS.CV_TAILOR_MULTI_STAGE]: 'true',
  [SETTING_KEYS.CV_TAILOR_ATS_CORRECTION]: 'true',
};