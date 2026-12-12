import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { CanonicalResume as ProfileResume, ResumeProfileDetails } from '@jobnavigator/shared';

export interface QAPair {
  question: string;
  answer: string;
}

export interface LocationPreference {
  city?: string;
  state?: string;
  country?: string;
  remote?: boolean;
  hybrid?: boolean;
  onsite?: boolean;
}

/** Canonical resume structure (matches CanonicalResume from resume.model) */
export interface CanonicalResume {
  basics: {
    name: string;
    email?: string | null;
    phone?: string | null;
    location?: string | null;
    linkedin?: string | null;
    github?: string | null;
    website?: string | null;
    summary?: string | null;
  };
  skills: Array<{
    name: string;
    category?: string | null;
    level?: 'beginner' | 'intermediate' | 'advanced' | 'expert' | null;
    evidence?: string | null;
  }>;
  experience: Array<{
    company: string;
    title: string;
    location?: string | null;
    startDate: string | null;
    endDate?: string | null;
    current: boolean;
    description?: string | null;
    highlights: string[];
    technologies: string[];
  }>;
  education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy?: string | null;
    location?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    gpa?: string | null;
    highlights: string[];
  }>;
  projects: Array<{
    name: string;
    description?: string | null;
    highlights: string[];
    technologies: string[];
    url?: string | null;
  }>;
  certifications: Array<{
    name: string;
    issuer: string;
    date?: string | null;
    url?: string | null;
  }>;
  languages: Array<{
    language: string;
    proficiency?: 'native' | 'fluent' | 'conversational' | 'basic' | null;
  }>;
}

/** Persona preferences for cover letter generation */
export interface PersonaPreferences {
  /** What the candidate values in a role */
  roleValues?: string;
  /** Why this company/industry */
  companyValues?: string;
  /** Notable achievements to highlight */
  keyAchievements?: string[];
  /** Custom notes for AI */
  customNotes?: string;
}

export interface PersonaDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  fullName?: string;
  email?: string;
  phone?: string;
  locations: LocationPreference[];
  skills: string[];
  workAuthorization?: string;
  eligibilityAnswers: Record<string, string>;
  qaBank: QAPair[];
  summary?: string;
  /** Full canonical resume content for use as tailoring/letter base */
  resumeContent?: ProfileResume;
  resumeProfileDetails?: ResumeProfileDetails;
  /** Preferences for cover letter generation */
  preferences?: PersonaPreferences;
  createdAt: Date;
  updatedAt: Date;
}

const personaSchema = new Schema<PersonaDoc>(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, unique: true, index: true },
    fullName: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true },
    phone: { type: String, trim: true },
    locations: [{ type: Schema.Types.Mixed, default: [] }],
    skills: [{ type: String, default: [] }],
    workAuthorization: { type: String, trim: true },
    eligibilityAnswers: { type: Schema.Types.Mixed, default: {} },
    qaBank: [{ question: String, answer: String }],
    summary: { type: String, trim: true },
    resumeContent: { type: Schema.Types.Mixed, default: null },
    resumeProfileDetails: { type: Schema.Types.Mixed },
    preferences: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);


export const Persona: Model<PersonaDoc> =
  mongoose.models.Persona ?? mongoose.model<PersonaDoc>('Persona', personaSchema);
