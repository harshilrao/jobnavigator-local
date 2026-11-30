import mongoose, { type Document, type Model, type Schema } from 'mongoose';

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
  type: GeneratedDocumentType;
  status: GeneratedDocumentStatus;
  canonicalContent: CanonicalResume | CanonicalCoverLetter;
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
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, maxlength: 200 },
  isBase: { type: Boolean, required: true, default: true, index: true },
  parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Resume', index: true },
  originalDocumentId: { type: mongoose.Schema.Types.ObjectId, ref: 'OriginalDocument', index: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', index: true },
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
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, maxlength: 200 },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', index: true },
  resumeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Resume', index: true },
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
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true, index: true },
  originalResumeId: { type: mongoose.Schema.Types.ObjectId, ref: 'OriginalDocument', required: true },
  matchReportId: { type: mongoose.Schema.Types.ObjectId, ref: 'MatchReport' },
  type: { type: String, enum: ['resume', 'cover-letter'], required: true },
  status: { type: String, enum: ['draft', 'approved', 'exported'], default: 'draft' },
  canonicalContent: { type: mongoose.Schema.Types.Mixed, required: true },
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

/** Default system resume template (ATS-friendly, single-column) */
export const DEFAULT_RESUME_TEMPLATE = {
  name: 'ATS Standard',
  description: 'Clean, single-column layout optimized for ATS parsing',
  htmlTemplate: `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>{{basics.name}} - Resume</title>
  <style>{{{css}}}</style>
</head>
<body>
  <div class="resume">
    <header class="header">
      <h1 class="name">{{basics.name}}</h1>
      <div class="contact">
        {{#if basics.email}}<span class="contact-item">{{basics.email}}</span>{{/if}}
        {{#if basics.phone}}<span class="contact-item">{{basics.phone}}</span>{{/if}}
        {{#if basics.location}}<span class="contact-item">{{basics.location}}</span>{{/if}}
        {{#if basics.linkedin}}<span class="contact-item"><a href="{{basics.linkedin}}">LinkedIn</a></span>{{/if}}
        {{#if basics.github}}<span class="contact-item"><a href="{{basics.github}}">GitHub</a></span>{{/if}}
        {{#if basics.website}}<span class="contact-item"><a href="{{basics.website}}">Website</a></span>{{/if}}
      </div>
    </header>

    {{#if basics.summary}}
    <section class="section">
      <h2>Summary</h2>
      <p>{{basics.summary}}</p>
    </section>
    {{/if}}

    {{#if skills.length}}
    <section class="section">
      <h2>Skills</h2>
      <ul class="skills-list">
        {{#each skills}}
        <li>{{name}}{{#if category}} ({{category}}){{/if}}{{#if level}} - {{level}}{{/if}}</li>
        {{/each}}
      </ul>
    </section>
    {{/if}}

    {{#if experience.length}}
    <section class="section">
      <h2>Experience</h2>
      {{#each experience}}
      <div class="entry">
        <div class="entry-header">
          <h3 class="title">{{title}}</h3>
          <span class="company">{{company}}</span>
        </div>
        <div class="entry-meta">
          {{#if location}}<span class="location">{{location}}</span>{{/if}}
          <span class="dates">{{startDate}} - {{#if current}}Present{{else}}{{endDate}}{{/if}}</span>
        </div>
        <p class="description">{{description}}</p>
        {{#if highlights.length}}
        <ul class="highlights">
          {{#each highlights}}<li>{{this}}</li>{{/each}}
        </ul>
        {{/if}}
        {{#if technologies.length}}
        <div class="technologies">Technologies: {{join technologies ", "}}</div>
        {{/if}}
      </div>
      {{/each}}
    </section>
    {{/if}}

    {{#if education.length}}
    <section class="section">
      <h2>Education</h2>
      {{#each education}}
      <div class="entry">
        <h3 class="degree">{{degree}}</h3>
        <span class="institution">{{institution}}</span>
        {{#if fieldOfStudy}}<span class="field">{{fieldOfStudy}}</span>{{/if}}
        {{#if location}}<span class="location">{{location}}</span>{{/if}}
        {{#if startDate || endDate}}<span class="dates">{{startDate}} - {{endDate}}</span>{{/if}}
        {{#if highlights.length}}
        <ul class="highlights">
          {{#each highlights}}<li>{{this}}</li>{{/each}}
        </ul>
        {{/if}}
      </div>
      {{/each}}
    </section>
    {{/if}}

    {{#if projects.length}}
    <section class="section">
      <h2>Projects</h2>
      {{#each projects}}
      <div class="entry">
        <h3 class="project-name">{{name}}</h3>
        <p class="description">{{description}}</p>
        {{#if highlights.length}}
        <ul class="highlights">
          {{#each highlights}}<li>{{this}}</li>{{/each}}
        </ul>
        {{/if}}
        {{#if technologies.length}}
        <div class="technologies">Technologies: {{join technologies ", "}}</div>
        {{/if}}
        {{#if url}}<div class="url"><a href="{{url}}">{{url}}</a></div>{{/if}}
      </div>
      {{/each}}
    </section>
    {{/if}}

    {{#if certifications.length}}
    <section class="section">
      <h2>Certifications</h2>
      {{#each certifications}}
      <div class="entry">
        <h3>{{name}}</h3>
        <span class="issuer">{{issuer}}</span>
        {{#if date}}<span class="date">{{date}}</span>{{/if}}
        {{#if url}}<a href="{{url}}">Verify</a>{{/if}}
      </div>
      {{/each}}
    </section>
    {{/if}}

    {{#if languages.length}}
    <section class="section">
      <h2>Languages</h2>
      <ul class="skills-list">
        {{#each languages}}
        <li>{{language}}{{#if proficiency}} ({{proficiency}}){{/if}}</li>
        {{/each}}
      </ul>
    </section>
    {{/if}}
  </div>
</body>
</html>`,
  cssTemplate: `@page { size: A4; margin: 20mm; }
* { box-sizing: border-box; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.5; color: #1a1a1a; }
.resume { max-width: 800px; margin: 0 auto; }
.header { text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 2px solid #2d2d2d; }
.name { font-size: 28pt; font-weight: 700; margin: 0 0 8px; color: #1a1a1a; }
.contact { display: flex; flex-wrap: wrap; justify-content: center; gap: 16px; font-size: 10pt; color: #4a4a4a; }
.contact-item a { color: #2d2d2d; text-decoration: none; }
.contact-item a:hover { text-decoration: underline; }
.section { margin-bottom: 24px; }
.section h2 { font-size: 14pt; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin: 0 0 12px; padding-bottom: 4px; border-bottom: 1px solid #e0e0e0; color: #1a1a1a; }
.entry { margin-bottom: 16px; }
.entry-header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 8px; }
.entry-header .title { font-size: 12pt; font-weight: 600; margin: 0; color: #1a1a1a; }
.entry-header .company { font-weight: 500; color: #333; }
.entry-meta { display: flex; gap: 16px; font-size: 10pt; color: #666; margin-bottom: 4px; }
.description { margin: 8px 0; color: #333; }
.highlights { margin: 8px 0 0; padding-left: 20px; }
.highlights li { margin: 4px 0; }
.technologies { font-size: 10pt; color: #666; font-style: italic; margin-top: 8px; }
.project-name { font-size: 11pt; font-weight: 600; margin: 0 0 4px; }
.degree { font-size: 11pt; font-weight: 600; margin: 0 0 4px; }
.institution { font-weight: 500; color: #333; }
.field { color: #666; font-size: 10pt; }
.skills-list { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
.skills-list li { background: #f5f5f5; padding: 4px 10px; border-radius: 4px; font-size: 10pt; }
.url a { color: #2d2d2d; text-decoration: none; }
.url a:hover { text-decoration: underline; }`,
  isDefault: true,
  isSystem: true,
};

/** Professional two-column resume template (modern, clean) */
export const PROFESSIONAL_RESUME_TEMPLATE = {
  name: 'Professional Two-Column',
  description: 'Modern two-column layout with sidebar for skills/contact, optimized for ATS',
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
        {{#if basics.summary}}
        <p class="summary">{{basics.summary}}</p>
        {{/if}}
      </header>

      <section class="sidebar-section">
        <h2>Contact</h2>
        <ul class="contact-list">
          {{#if basics.email}}<li><span class="icon">✉</span>{{basics.email}}</li>{{/if}}
          {{#if basics.phone}}<li><span class="icon">📞</span>{{basics.phone}}</li>{{/if}}
          {{#if basics.location}}<li><span class="icon">📍</span>{{basics.location}}</li>{{/if}}
          {{#if basics.linkedin}}<li><span class="icon">🔗</span><a href="{{basics.linkedin}}">LinkedIn</a></li>{{/if}}
          {{#if basics.github}}<li><span class="icon">💻</span><a href="{{basics.github}}">GitHub</a></li>{{/if}}
          {{#if basics.website}}<li><span class="icon">🌐</span><a href="{{basics.website}}">Website</a></li>{{/if}}
        </ul>
      </section>

      {{#if skills.length}}
      <section class="sidebar-section">
        <h2>Skills</h2>
        <div class="skills-grouped">
          {{#each skills}}
          <div class="skill-category">
            {{#if category}}<h3>{{category}}</h3>{{/if}}
            <ul class="skill-tags">
              <li>{{name}}{{#if level}} <span class="level">({{level}})</span>{{/if}}</li>
            </ul>
          </div>
          {{/each}}
        </div>
      </section>
      {{/if}}

      {{#if certifications.length}}
      <section class="sidebar-section">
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

      {{#if languages.length}}
      <section class="sidebar-section">
        <h2>Languages</h2>
        <ul class="lang-list">
          {{#each languages}}
          <li>{{language}}{{#if proficiency}} <span class="proficiency">({{proficiency}})</span>{{/if}}</li>
          {{/each}}
        </ul>
      </section>
      {{/if}}
    </aside>

    <!-- Main Content -->
    <main class="main-content">
      {{#if experience.length}}
      <section class="main-section">
        <h2>Experience</h2>
        {{#each experience}}
        <article class="entry">
          <header class="entry-header">
            <div>
              <h3 class="title">{{title}}</h3>
              <p class="company">{{company}}{{#if location}} · {{location}}{{/if}}</p>
            </div>
            <time class="dates" datetime="{{startDate}}">{{startDate}} - {{#if current}}Present{{else}}{{endDate}}{{/if}}</time>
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

      {{#if education.length}}
      <section class="main-section">
        <h2>Education</h2>
        {{#each education}}
        <article class="entry">
          <header class="entry-header">
            <div>
              <h3 class="degree">{{degree}}</h3>
              <p class="institution">{{institution}}{{#if fieldOfStudy}}, {{fieldOfStudy}}{{/if}}</p>
            </div>
            {{#if startDate || endDate}}<time class="dates">{{startDate}} - {{endDate}}</time>{{/if}}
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
    </main>
  </div>
</body>
</html>`,
  cssTemplate: `@page { size: A4; margin: 0; }
@media print {
  .resume-grid { display: grid !important; grid-template-columns: 280px 1fr !important; }
  .sidebar { border-right: 2px solid #2d2d2d !important; }
}
* { box-sizing: border-box; }
body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 10.5pt; line-height: 1.55; color: #1a1a1a; margin: 0; background: #fff; }
.resume-grid { display: grid; grid-template-columns: 280px 1fr; min-height: 100vh; max-width: 210mm; margin: 0 auto; box-shadow: 0 0 0 1px #e0e0e0; }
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
.gpa { font-size: 9.5pt; color: #666; font-style: italic; margin: 8px 0 0; }`,
  isDefault: false,
  isSystem: true,
};

/** Default system cover letter template */
export const DEFAULT_COVER_LETTER_TEMPLATE = {
  name: 'Professional Standard',
  description: 'Classic business letter format',
  htmlTemplate: `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Cover Letter - {{header.senderName}}</title>
  <style>{{{css}}}</style>
</head>
<body>
  <div class="letter">
    <header class="letter-header">
      <div class="sender">
        <p class="sender-name">{{header.senderName}}</p>
        {{#if header.senderEmail}}<p>{{header.senderEmail}}</p>{{/if}}
        {{#if header.senderPhone}}<p>{{header.senderPhone}}</p>{{/if}}
        {{#if header.senderLocation}}<p>{{header.senderLocation}}</p>{{/if}}
      </div>
      <div class="date">{{header.date}}</div>
      <div class="recipient">
        {{#if header.recipientName}}<p>{{header.recipientName}}</p>{{/if}}
        {{#if header.recipientTitle}}<p>{{header.recipientTitle}}</p>{{/if}}
        <p>{{header.companyName}}</p>
        {{#if header.companyAddress}}<p>{{header.companyAddress}}</p>{{/if}}
      </div>
    </header>

    <div class="salutation">{{salutation}}</div>

    <div class="body">
      {{#each body}}
      <p>{{this}}</p>
      {{/each}}
    </div>

    <div class="closing">
      <p>{{closing}}</p>
      <p class="signature">{{signature}}</p>
    </div>
  </div>
</body>
</html>`,
  cssTemplate: `@page { size: A4; margin: 25mm; }
* { box-sizing: border-box; }
body { font-family: Georgia, 'Times New Roman', Times, serif; font-size: 12pt; line-height: 1.6; color: #1a1a1a; }
.letter { max-width: 700px; margin: 0 auto; }
.letter-header { display: flex; justify-content: space-between; margin-bottom: 32px; }
.sender { text-align: left; }
.sender-name { font-weight: 600; font-size: 13pt; margin: 0 0 4px; }
.sender p { margin: 2px 0; color: #444; font-size: 11pt; }
.date { text-align: right; margin-bottom: 24px; color: #444; }
.recipient { text-align: right; margin-bottom: 24px; }
.recipient p { margin: 2px 0; }
.salutation { margin-bottom: 16px; font-weight: 500; }
.body { margin-bottom: 24px; }
.body p { margin: 0 0 12px; text-align: justify; }
.closing { margin-top: 24px; }
.signature { margin-top: 48px; font-weight: 500; }`,
  isDefault: true,
  isSystem: true,
};