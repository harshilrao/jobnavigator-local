import type { AutopilotEvent, ResumeFactCorrection } from '@jobnavigator/shared';
import type { AutopilotRun } from './autopilot/optimizer';
import mongoose, { type Document, type Model } from 'mongoose';

/** Resume template document */
export interface ResumeTemplateDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  name: string;
  description?: string;
  htmlTemplate: string;
  cssTemplate: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Cover letter template document */
export interface CoverLetterTemplateDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  name: string;
  description?: string;
  htmlTemplate: string;
  cssTemplate: string;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Resume page format */
export type PageFormat = 'A4' | 'Letter';

/** Resume document - persistent entity (replaces GeneratedDocument for resumes) */
export interface ResumeDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  name: string;
  isBase: boolean;
  parentId?: mongoose.Types.ObjectId; // For tailored copies (from another Resume)
  originalDocumentId?: mongoose.Types.ObjectId; // For tailored copies from OriginalDocument
  jobId?: mongoose.Types.ObjectId; // Job this resume was tailored for
  template: string; // Template ID/name
  pageFormat: PageFormat;
  jsonData: CanonicalResume; // Full canonical resume data
  suggestedBullets?: Array<{
    experienceIndex: number;
    bullets: string[];
  }>; // LLM-suggested bullets for user review
  createdAt: Date;
  updatedAt: Date;
}

/** Cover letter document - persistent entity */
export interface CoverLetterDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  name: string;
  jobId?: mongoose.Types.ObjectId;
  resumeId?: mongoose.Types.ObjectId; // Resume used as base
  fromPersona: boolean; // Whether generated from persona
  template: string; // Template ID/name
  pageFormat: PageFormat;
  jsonData: CanonicalCoverLetter;
  voice: string; // Voice preset ID used
  length: 'concise' | 'standard' | 'detailed';
  createdAt: Date;
  updatedAt: Date;
}

/** Generated document type (legacy - for backwards compat) */
export type GeneratedDocumentType = 'resume' | 'cover-letter';

/** Generated document status (legacy) */
export type GeneratedDocumentStatus = 'draft' | 'approved' | 'exported';

/** Canonical resume structure (stored as Mixed) */
export interface CanonicalResume {
  basics: {
    name: string;
    headline?: string | null;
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
    suggested_bullets?: string[]; // LLM-suggested alternative bullets for user review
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
  awards?: Array<CanonicalResume['certifications'][number] & { description?: string | null }>;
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

/** Canonical cover letter structure (stored as Mixed) */
export interface CanonicalCoverLetter {
  header: {
    senderName: string;
    senderEmail: string;
    senderPhone?: string | null;
    senderLocation?: string | null;
    recipientName?: string | null;
    recipientTitle?: string | null;
    companyName: string;
    companyAddress?: string | null;
    date: string;
  };
  salutation?: string | null;
  body: string[];
  closing?: string | null;
  signature?: string | null;
  tone?: 'professional' | 'enthusiastic' | 'confident' | 'conversational' | null;
  length?: 'concise' | 'standard' | 'detailed' | null;
}

/** Generated document document (legacy - kept for backwards compat) */
export interface GeneratedDocumentDoc extends Document {
  ownerId: mongoose.Types.ObjectId;
  jobId: mongoose.Types.ObjectId;
  originalResumeId: mongoose.Types.ObjectId;
  matchReportId?: mongoose.Types.ObjectId;
  resumeId?: mongoose.Types.ObjectId;
  type: GeneratedDocumentType;
  status: GeneratedDocumentStatus;
  canonicalContent: CanonicalResume | CanonicalCoverLetter;
  sourceFacts?: CanonicalResume;
  autopilot?: AutopilotRun & { ticket: string };
  autopilotLog?: AutopilotEvent[];
  confirmedCorrections?: ResumeFactCorrection[];
  templateId?: mongoose.Types.ObjectId;
  templateName?: string;
  gridFsFileId?: mongoose.Types.ObjectId; // For exported PDF/DOCX
  fileName?: string;
  createdAt: Date;
  updatedAt: Date;
  exportedAt?: Date;
}

// Resume Schema
const ResumeSchema = new mongoose.Schema<ResumeDoc>({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, maxlength: 200 },
  isBase: { type: Boolean, required: true, default: true },
  parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Resume' },
  originalDocumentId: { type: mongoose.Schema.Types.ObjectId, ref: 'OriginalDocument' },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job' },
  template: { type: String, required: true, default: 'ATS Standard' },
  pageFormat: { type: String, enum: ['A4', 'Letter'], default: 'A4' },
  jsonData: { type: mongoose.Schema.Types.Mixed, required: true },
  suggestedBullets: [{
    experienceIndex: { type: Number, required: true },
    bullets: [{ type: String }],
  }],
}, { timestamps: true });

// Cover Letter Schema
const CoverLetterSchema = new mongoose.Schema<CoverLetterDoc>({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, maxlength: 200 },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job' },
  resumeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Resume' },
  fromPersona: { type: Boolean, required: true, default: false },
  template: { type: String, required: true, default: 'Professional Standard' },
  pageFormat: { type: String, enum: ['A4', 'Letter'], default: 'A4' },
  jsonData: { type: mongoose.Schema.Types.Mixed, required: true },
  voice: { type: String, required: true, default: 'professional' },
  length: { type: String, enum: ['concise', 'standard', 'detailed'], default: 'standard' },
}, { timestamps: true });

// Resume Template Schema
const ResumeTemplateSchema = new mongoose.Schema<ResumeTemplateDoc>({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, maxlength: 100 },
  description: { type: String },
  htmlTemplate: { type: String, required: true },
  cssTemplate: { type: String, required: true },
  isDefault: { type: Boolean, default: false },
  isSystem: { type: Boolean, default: false },
}, { timestamps: true });

// Cover Letter Template Schema
const CoverLetterTemplateSchema = new mongoose.Schema<CoverLetterTemplateDoc>({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, maxlength: 100 },
  description: { type: String },
  htmlTemplate: { type: String, required: true },
  cssTemplate: { type: String, required: true },
  isDefault: { type: Boolean, default: false },
  isSystem: { type: Boolean, default: false },
}, { timestamps: true });

// Generated Document Schema
const GeneratedDocumentSchema = new mongoose.Schema<GeneratedDocumentDoc>({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
  resumeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Resume' },
  originalResumeId: { type: mongoose.Schema.Types.ObjectId, ref: 'OriginalDocument', required: true },
  matchReportId: { type: mongoose.Schema.Types.ObjectId, ref: 'MatchReport' },
  type: { type: String, enum: ['resume', 'cover-letter'], required: true },
  status: { type: String, enum: ['draft', 'approved', 'exported'], default: 'draft' },
  canonicalContent: { type: mongoose.Schema.Types.Mixed, required: true },
  sourceFacts: { type: mongoose.Schema.Types.Mixed, select: false },
  autopilot: { type: mongoose.Schema.Types.Mixed, select: false },
  autopilotLog: { type: mongoose.Schema.Types.Mixed, select: false },
  confirmedCorrections: { type: mongoose.Schema.Types.Mixed, select: false },
  templateId: { type: mongoose.Schema.Types.ObjectId, ref: 'ResumeTemplate' },
  templateName: { type: String },
  gridFsFileId: { type: mongoose.Schema.Types.ObjectId },
  fileName: { type: String },
  exportedAt: { type: Date },
}, { timestamps: true });

// Indexes
ResumeSchema.index({ ownerId: 1, isBase: 1, createdAt: -1 });
ResumeSchema.index({ ownerId: 1, jobId: 1 });
ResumeSchema.index({ parentId: 1 });

CoverLetterSchema.index({ ownerId: 1, jobId: 1 });
CoverLetterSchema.index({ ownerId: 1, resumeId: 1 });
CoverLetterSchema.index({ ownerId: 1, createdAt: -1 });

GeneratedDocumentSchema.index({ ownerId: 1, jobId: 1, type: 1 });
GeneratedDocumentSchema.index({ ownerId: 1, createdAt: -1 });
GeneratedDocumentSchema.index({ originalResumeId: 1 });

// Models
export const Resume: Model<ResumeDoc> =
  mongoose.models.Resume ?? mongoose.model<ResumeDoc>('Resume', ResumeSchema);

export const CoverLetter: Model<CoverLetterDoc> =
  mongoose.models.CoverLetter ?? mongoose.model<CoverLetterDoc>('CoverLetter', CoverLetterSchema);

export const ResumeTemplate: Model<ResumeTemplateDoc> =
  mongoose.models.ResumeTemplate ?? mongoose.model<ResumeTemplateDoc>('ResumeTemplate', ResumeTemplateSchema);

export const CoverLetterTemplate: Model<CoverLetterTemplateDoc> =
  mongoose.models.CoverLetterTemplate ?? mongoose.model<CoverLetterTemplateDoc>('CoverLetterTemplate', CoverLetterTemplateSchema);

export const GeneratedDocument: Model<GeneratedDocumentDoc> =
  mongoose.models.GeneratedDocument ?? mongoose.model<GeneratedDocumentDoc>('GeneratedDocument', GeneratedDocumentSchema);

/** Default system resume template (ATS-friendly, single-column). */
export const DEFAULT_RESUME_TEMPLATE = {
  name: 'ATS Standard',
  description: 'Single-column resume with standard section headings and selectable text.',
  htmlTemplate: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
  <title>{{basics.name}} — Resume</title>
  <style>{{{css}}}</style>
</head>
<body>
  <main class="resume">
    <header class="resume-header">
      <h1>{{basics.name}}</h1>
      {{#if basics.headline}}<p class="headline">{{basics.headline}}</p>{{/if}}
      <ul class="contact" aria-label="Contact details">
        {{#if basics.email}}<li><a href="mailto:{{basics.email}}">{{basics.email}}</a></li>{{/if}}
        {{#if basics.phone}}<li>{{basics.phone}}</li>{{/if}}
        {{#if basics.location}}<li>{{basics.location}}</li>{{/if}}
        {{#if basics.linkedin}}<li><a href="{{basics.linkedin}}">LinkedIn</a></li>{{/if}}
        {{#if basics.github}}<li><a href="{{basics.github}}">GitHub</a></li>{{/if}}
        {{#if basics.website}}<li><a href="{{basics.website}}">Portfolio</a></li>{{/if}}
      </ul>
    </header>

    {{#if basics.summary}}
    <section>
      <h2>Professional Summary</h2>
      <p>{{basics.summary}}</p>
    </section>
    {{/if}}

    {{#if skills}}
    <section>
      <h2>Technical Skills</h2>
      {{#each skillGroups}}<p>{{#if category}}<strong>{{category}}:</strong> {{/if}}{{join names ", "}}</p>{{/each}}
    </section>
    {{/if}}

    {{#if experience}}
    <section>
      <h2>Work Experience</h2>
      {{#each experience}}
      <article>
        <header>
          <h3>{{experienceHeading title company}}</h3>
          {{#if (or location (or startDate (or endDate current)))}}
          <p class="meta">{{location}}{{#if location}}{{#if (or startDate (or endDate current))}} · {{/if}}{{/if}}{{dateRange startDate endDate current}}</p>
          {{/if}}
        </header>
        {{#if description}}<p>{{description}}</p>{{/if}}
        {{#if highlights}}<ul class="bullets">{{#each highlights}}<li>{{this}}</li>{{/each}}</ul>{{/if}}
        {{#if additionalTechnologies}}<p class="detail"><strong>Technologies:</strong> {{join additionalTechnologies ", "}}</p>{{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if projects}}
    <section>
      <h2>Projects</h2>
      {{#each projects}}
      <article>
        <h3>{{name}}</h3>
        {{#if description}}<p>{{description}}</p>{{/if}}
        {{#if highlights}}<ul class="bullets">{{#each highlights}}<li>{{this}}</li>{{/each}}</ul>{{/if}}
        {{#if additionalTechnologies}}<p class="detail"><strong>Technologies:</strong> {{join additionalTechnologies ", "}}</p>{{/if}}
        {{#if url}}<p class="detail"><a href="{{url}}">{{url}}</a></p>{{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if education}}
    <section>
      <h2>Education</h2>
      {{#each education}}
      <article>
        <header>
          {{#if (or degree fieldOfStudy)}}
          <h3>{{degree}}{{#if fieldOfStudy}}{{#if degree}}, {{/if}}{{fieldOfStudy}}{{/if}}</h3>
          {{#if institution}}<p class="meta">{{institution}}</p>{{/if}}
          {{else}}
          <h3>{{institution}}</h3>
          {{/if}}
          {{#if (or location (or startDate endDate))}}<p class="meta">{{location}}{{#if (or startDate endDate)}}{{#if location}} · {{/if}}{{dateRange startDate endDate}}{{/if}}</p>{{/if}}
        </header>
        {{#if gpa}}<p class="detail">GPA: {{gpa}}</p>{{/if}}
        {{#if highlights}}<ul class="bullets">{{#each highlights}}<li>{{this}}</li>{{/each}}</ul>{{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if certifications}}
    <section>
      <h2>Certifications</h2>
      {{#each certifications}}
      <article>
        <h3>{{#if url}}<a href="{{url}}">{{name}}</a>{{else}}{{name}}{{/if}}</h3>
        {{#if (or issuer date)}}<p class="meta">{{issuer}}{{#if issuer}}{{#if date}} · {{/if}}{{/if}}{{date}}</p>{{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if awards}}
    <section>
      <h2>Achievements and Recognition</h2>
      {{#each awards}}
      <article>
        <h3>{{#if url}}<a href="{{url}}">{{name}}</a>{{else}}{{name}}{{/if}}</h3>
        {{#if (or issuer date)}}<p class="meta">{{issuer}}{{#if issuer}}{{#if date}} · {{/if}}{{/if}}{{date}}</p>{{/if}}
        {{#if description}}<p>{{description}}</p>{{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if languages}}
    <section>
      <h2>Languages</h2>
      <ul class="skills">
        {{#each languages}}<li>{{language}}{{#if proficiency}} ({{proficiency}}){{/if}}{{#unless @last}}, {{/unless}}</li>{{/each}}
      </ul>
    </section>
    {{/if}}
  </main>
</body>
</html>`,
  cssTemplate: `* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #182235; font: 10.5pt/1.24 Arial, Helvetica, sans-serif; overflow-wrap: anywhere; }
.resume { max-width: 8.5in; margin: 0 auto; padding: clamp(14px, 4vw, 36px); }
.resume-header { border-bottom: 2px solid #244465; padding-bottom: 5pt; margin-bottom: 7pt; break-inside: avoid; }
.headline { font-weight: 600; margin-bottom: 3pt; }
h1, h2, h3, p, ul { margin: 0; }
h1 { font-size: 25pt; line-height: 1.1; margin-bottom: 4pt; letter-spacing: -0.03em; }
.contact { padding: 0; list-style: none; color: #384b5d; font-size: 9.5pt; }
.contact li { display: inline; }
.contact li + li::before { content: "  |  "; white-space: pre; color: #64748b; }
section + section { margin-top: 7pt; }
h2 { font-size: 11pt; color: #244465; border-bottom: 1px solid #bac6d2; padding-bottom: 2pt; margin-bottom: 4pt; }
h3 { font-size: 10.5pt; }
h2, h3:not(:last-child), article > header:not(:last-child) { break-after: avoid; }
article > header, .bullets li { break-inside: avoid; }
article + article { margin-top: 5pt; }
article p:not(.meta), .bullets { margin-top: 3pt; }
.meta, .detail { font-size: 9.5pt; color: #384b5d; }
.bullets { padding-left: 16pt; }
.bullets li + li { margin-top: 1pt; }
.skills { list-style: none; padding: 0; }
.skills li { display: inline; }
a { color: inherit; text-underline-offset: 2px; }
p, li { orphans: 2; widows: 2; }
@media print {
  .resume { max-width: none; padding: 0; }
  article { break-inside: avoid; }
}`,
  isDefault: true,
  isSystem: true,
};

// Keep the same semantic sections and safe links as ATS Standard.
export const TECHNICAL_RESUME_TEMPLATE = {
  ...DEFAULT_RESUME_TEMPLATE,
  name: 'Technical',
  description: 'Compact single column with a teal headline, grouped skills and action-focused experience.',
  isDefault: false,
  cssTemplate: DEFAULT_RESUME_TEMPLATE.cssTemplate + `
.resume-header { display: grid; grid-template-columns: auto auto; align-items: baseline; border-color: #00675e; }
.contact { grid-column: 1 / -1; }
.headline { text-align: right; }
section + section { margin-top: 6pt; }
article + article { margin-top: 4pt; }
body { font-size: 10pt; line-height: 1.2; }
h1, h2, .headline { color: #00675e; }
h1 { font-size: 21pt; }
.headline { font-size: 13pt; }
h2 { border-color: #b3ceca; padding-bottom: 1pt; margin-bottom: 3pt; text-transform: uppercase; font-size: 10.5pt; }
article header h3, article header .meta { display: inline; }
article header .meta::before { content: " | "; }
.bullets { padding-left: 12pt; }
@media print {
  @page { margin: 13mm 15mm; }
  article { break-inside: auto; }
  article > header { break-inside: avoid; }
}`,
};

export const selectableResumeTemplates = [DEFAULT_RESUME_TEMPLATE, TECHNICAL_RESUME_TEMPLATE];

/** Professional two-column resume template (modern, clean) */
export const PROFESSIONAL_RESUME_TEMPLATE = {
  name: 'Professional Two-Column',
  description: 'Two-column resume with contact details in the sidebar.',
  htmlTemplate: `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>{{basics.name}} - Resume</title>
  <style>{{{css}}}</style>
</head>
<body>
  <div class="resume-grid">
    <!-- Sidebar -->
    <aside class="sidebar">
      <header class="sidebar-header">
        <h1 class="name">{{basics.name}}</h1>
        {{#if basics.headline}}<p>{{basics.headline}}</p>{{/if}}
      </header>

      <section class="sidebar-section">
        <h2>Contact</h2>
        <ul class="contact-list">
          {{#if basics.email}}<li><span class="icon">✉</span><a href="mailto:{{basics.email}}">{{basics.email}}</a></li>{{/if}}
          {{#if basics.phone}}<li><span class="icon">📞</span>{{basics.phone}}</li>{{/if}}
          {{#if basics.location}}<li><span class="icon">📍</span>{{basics.location}}</li>{{/if}}
          {{#if basics.linkedin}}<li><span class="icon">🔗</span><a href="{{basics.linkedin}}">LinkedIn</a></li>{{/if}}
          {{#if basics.github}}<li><span class="icon">💻</span><a href="{{basics.github}}">GitHub</a></li>{{/if}}
          {{#if basics.website}}<li><span class="icon">🌐</span><a href="{{basics.website}}">Website</a></li>{{/if}}
        </ul>
      </section>

      {{#if languages.length}}
      <section class="sidebar-section">
        <h2>Languages</h2>
        <ul class="lang-list">{{#each languages}}<li>{{language}}{{#if proficiency}} ({{proficiency}}){{/if}}</li>{{/each}}</ul>
      </section>
      {{/if}}
    </aside>

    <!-- Main Content -->
    <main class="main-content">
      {{#if basics.summary}}
      <section class="main-section">
        <h2>Professional Summary</h2>
        <p class="description">{{basics.summary}}</p>
      </section>
      {{/if}}

      {{#if experience.length}}
      <section class="main-section">
        <h2>Experience</h2>
        {{#each experience}}
        <article class="entry">
          <header class="entry-header">
            <div>
              <h3 class="title">{{experienceHeading title company}}</h3>
              {{#if location}}<p class="company">{{location}}</p>{{/if}}
            </div>
            {{#if (or startDate (or endDate current))}}<span class="dates">{{dateRange startDate endDate current}}</span>{{/if}}
          </header>
          {{#if description}}<p class="description">{{description}}</p>{{/if}}
          {{#if highlights.length}}
          <ul class="highlights">
            {{#each highlights}}<li>{{this}}</li>{{/each}}
          </ul>
          {{/if}}
          {{#if technologies.length}}
          <div class="technologies"><strong>Technologies:</strong> {{join technologies ", "}}</div>
          {{/if}}
        </article>
        {{/each}}
      </section>
      {{/if}}

      {{#if projects.length}}
      <section class="main-section">
        <h2>Projects</h2>
        {{#each projects}}
        <article class="entry">
          <header class="entry-header">
            <h3 class="title">{{name}}</h3>
            {{#if url}}<a class="project-link" href="{{url}}" target="_blank">View Project →</a>{{/if}}
          </header>
          {{#if description}}<p class="description">{{description}}</p>{{/if}}
          {{#if highlights.length}}
          <ul class="highlights">
            {{#each highlights}}<li>{{this}}</li>{{/each}}
          </ul>
          {{/if}}
          {{#if technologies.length}}
          <div class="technologies"><strong>Technologies:</strong> {{join technologies ", "}}</div>
          {{/if}}
        </article>
        {{/each}}
      </section>
      {{/if}}

      {{#if skills.length}}
      <section class="main-section">
        <h2>Skills</h2>
        <div class="skills-grouped">
          {{#each skillGroups}}<p>{{#if category}}<strong>{{category}}:</strong> {{/if}}{{join names ", "}}</p>{{/each}}
        </div>
      </section>
      {{/if}}

      {{#if education.length}}
      <section class="main-section">
        <h2>Education</h2>
        {{#each education}}
        <article class="entry">
          <header class="entry-header">
            <div>
              {{#if (or degree fieldOfStudy)}}
              <h3 class="degree">{{degree}}{{#if fieldOfStudy}}{{#if degree}}, {{/if}}{{fieldOfStudy}}{{/if}}</h3>
              {{#if institution}}<p class="institution">{{institution}}</p>{{/if}}
              {{else}}<h3 class="degree">{{institution}}</h3>{{/if}}
            </div>
            {{#if (or startDate endDate)}}<span class="dates">{{dateRange startDate endDate}}</span>{{/if}}
          </header>
          {{#if highlights.length}}
          <ul class="highlights">
            {{#each highlights}}<li>{{this}}</li>{{/each}}
          </ul>
          {{/if}}
          {{#if gpa}}<p class="gpa">GPA: {{gpa}}</p>{{/if}}
        </article>
        {{/each}}
      </section>
      {{/if}}

      {{#if certifications.length}}
      <section class="main-section">
        <h2>Certifications</h2>
        <ul class="cert-list">
          {{#each certifications}}
          <li>
            <strong>{{name}}</strong> — {{issuer}}
            {{#if date}}<span class="date">{{date}}</span>{{/if}}
          </li>
          {{/each}}
        </ul>
      </section>
      {{/if}}
      {{#if awards}}
      <section class="main-section">
        <h2>Achievements and Recognition</h2>
        <ul>{{#each awards}}<li>{{name}}{{#if issuer}}, {{issuer}}{{/if}}{{#if date}}, {{date}}{{/if}}{{#if description}} — {{description}}{{/if}}</li>{{/each}}</ul>
      </section>
      {{/if}}
    </main>
  </div>
</body>
</html>`,
  cssTemplate: `@media print {
  body .resume-grid { grid-template-columns: minmax(0, 32%) minmax(0, 1fr); min-height: 0; box-shadow: none; }
  .resume-grid .sidebar, .resume-grid .main-content { padding: 16px; }
  .sidebar { border-right: 2px solid #2d2d2d !important; }
}
* { box-sizing: border-box; }
body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 10.5pt; line-height: 1.55; color: #1a1a1a; margin: 0; background: #fff; }
.resume-grid { display: grid; grid-template-columns: minmax(0, 32%) minmax(0, 1fr); overflow-wrap: anywhere; min-height: 100vh; max-width: 210mm; margin: 0 auto; box-shadow: 0 0 0 1px #e0e0e0; }
.sidebar { background: #fafafa; padding: 32px 24px; border-right: 2px solid #e0e0e0; }
.sidebar-header { margin-bottom: 32px; }
.sidebar-header .name { font-size: 22pt; font-weight: 700; color: #1a1a1a; margin: 0 0 12px; line-height: 1.2; }
.sidebar-header .summary { font-size: 10pt; color: #444; line-height: 1.6; margin: 0; }
.sidebar-section { margin-bottom: 28px; }
.sidebar-section h2 { font-size: 10pt; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; color: #2d2d2d; margin: 0 0 12px; padding-bottom: 6px; border-bottom: 1px solid #e0e0e0; }
.contact-list, .cert-list, .lang-list { list-style: none; padding: 0; margin: 0; }
.contact-list li { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 10px; font-size: 9.5pt; color: #444; }
.contact-list .icon { flex-shrink: 0; width: 16px; text-align: center; color: #666; }
.contact-list a { color: #2d2d2d; text-decoration: none; }
.contact-list a:hover { text-decoration: underline; }
.skills-grouped { display: flex; flex-direction: column; gap: 10px; }
.skill-category h3 { font-size: 9pt; font-weight: 600; color: #666; text-transform: uppercase; letter-spacing: 0.5px; margin: 0 0 6px; }
.skill-tags { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.skill-tags li { background: #fff; border: 1px solid #e0e0e0; padding: 4px 10px; border-radius: 4px; font-size: 9pt; color: #333; }
.skill-tags .level { color: #888; font-size: 8.5pt; }
.cert-list li, .lang-list li { margin-bottom: 10px; font-size: 9.5pt; color: #333; }
.cert-list .date { display: block; color: #888; font-size: 8.5pt; margin-top: 2px; }
.main-content { padding: 32px 40px; }
.main-section { margin-bottom: 32px; }
.main-section h2 { font-size: 12pt; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; color: #1a1a1a; margin: 0 0 20px; padding-bottom: 8px; border-bottom: 2px solid #2d2d2d; }
.entry { margin-bottom: 20px; }
.entry-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 8px; }
.entry-header .title { font-size: 12pt; font-weight: 600; color: #1a1a1a; margin: 0; }
.entry-header .company { font-size: 10.5pt; color: #444; margin: 2px 0 0; }
.entry-header .degree { font-size: 12pt; font-weight: 600; color: #1a1a1a; margin: 0; }
.entry-header .institution { font-size: 10.5pt; color: #444; margin: 2px 0 0; }
.entry-header .dates { font-size: 9.5pt; color: #666; white-space: nowrap; font-weight: 500; }
.project-link { font-size: 9.5pt; color: #2d2d2d; text-decoration: none; font-weight: 500; }
.project-link:hover { text-decoration: underline; }
.description { font-size: 10pt; color: #444; margin: 0 0 8px; line-height: 1.6; }
.highlights { list-style: none; padding: 0; margin: 0 0 8px; }
.highlights li { position: relative; padding-left: 18px; margin: 5px 0; font-size: 10pt; color: #333; line-height: 1.55; }
.highlights li::before { content: "•"; position: absolute; left: 0; color: #2d2d2d; font-weight: bold; }
.technologies { font-size: 9pt; color: #666; font-style: italic; }
.gpa { font-size: 9.5pt; color: #666; font-style: italic; margin: 8px 0 0; }
@media screen and (max-width: 540px) {
  .resume-grid { grid-template-columns: 1fr; }
  .sidebar, .main-content { padding: 18px; }
}`,
  isDefault: false,
  isSystem: true,
};

/** Default system cover letter template */
export const DEFAULT_COVER_LETTER_TEMPLATE = {
  name: 'Professional Standard',
  description: 'Single-column business letter with a compact contact header',
  htmlTemplate: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cover Letter · {{header.senderName}}</title>
  <style>{{{css}}}</style>
</head>
<body>
  <main class="letter">
    <header class="sender">
      <h1>{{header.senderName}}</h1>
      <ul class="contact">
        {{#if header.senderEmail}}<li>{{header.senderEmail}}</li>{{/if}}
        {{#if header.senderPhone}}<li>{{header.senderPhone}}</li>{{/if}}
        {{#if header.senderLocation}}<li>{{header.senderLocation}}</li>{{/if}}
      </ul>
    </header>
    {{#if header.date}}<p class="date">{{header.date}}</p>{{/if}}
    <div class="recipient">
      {{#if header.recipientName}}<p>{{header.recipientName}}</p>{{/if}}
      {{#if header.recipientTitle}}<p>{{header.recipientTitle}}</p>{{/if}}
      {{#if header.companyName}}<p>{{header.companyName}}</p>{{/if}}
      {{#if header.companyAddress}}<p class="address">{{header.companyAddress}}</p>{{/if}}
    </div>
    {{#if salutation}}<p class="salutation">{{salutation}}</p>{{/if}}
    {{#each body}}<p class="paragraph">{{this}}</p>{{/each}}
    <footer class="signature">
      {{#if closing}}<p>{{closing}}</p>{{/if}}
      {{#if signature}}<p><strong>{{signature}}</strong></p>{{/if}}
    </footer>
  </main>
</body>
</html>`,
  cssTemplate: `* { box-sizing: border-box; }
body { margin: 0; background: white; color: #172437; font: 11pt/1.55 Arial, Helvetica, sans-serif; }
.letter { max-width: 760px; margin: 0 auto; }
.letter p { margin: 0; }
.sender { break-inside: avoid; border-bottom: 2px solid #344961; padding-bottom: 12pt; margin-bottom: 14pt; }
.sender h1 { margin: 0; font-size: 23pt; line-height: 1.15; }
.contact { list-style: none; display: flex; flex-wrap: wrap; gap: 2pt 12pt; color: #44566b; font-size: 9.5pt; padding: 0; margin: 4pt 0 0; overflow-wrap: anywhere; }
.contact:empty, .recipient:not(:has(p)), .signature:not(:has(p)) { display: none; }
.letter .date { margin-bottom: 10pt; }
.recipient { break-inside: avoid; margin-bottom: 12pt; }
.address { white-space: pre-line; }
.letter .salutation, .letter .paragraph { margin-bottom: 10pt; }
.paragraph { orphans: 2; widows: 2; }
.signature { break-inside: avoid; margin-top: 12pt; }
.signature p + p { margin-top: 3pt; }
@media screen { .letter { padding: clamp(18px, 5vw, 48px); } }`,
  isDefault: true,
  isSystem: true,
};
