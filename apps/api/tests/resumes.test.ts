import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { Document, Packer, Paragraph } from 'docx';
import mammoth from 'mammoth';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { connectDB, closeDB } from '../src/config/mongodb';
import { MatchReport } from '../src/modules/ai/ai.model';
import { DEFAULT_RESUME_TEMPLATE, GeneratedDocument, PROFESSIONAL_RESUME_TEMPLATE, ResumeTemplate } from '../src/modules/resumes/resume.model';
import { exportHtmlToPdf, shutdownBrowserPool } from '../src/modules/resumes/pdfExport';
import { buildHtml, type TailoredResumeResponse } from '../src/modules/resumes/resume.service';
import { setSetting } from '../src/modules/settings/settings.service';

const sampleResume = {
  basics: {
    name: 'Morgan Chen',
    email: 'morgan@example.invalid',
    location: 'Toronto, ON',
    summary: 'Software developer focused on reliable internal tools and accessible dashboards.',
  },
  skills: [{ name: 'TypeScript' }, { name: 'PostgreSQL' }],
  experience: [{
    title: 'Software Developer',
    company: 'Northline & Co.',
    startDate: '2022',
    current: true,
    description: '',
    highlights: ['Built dashboards for the support team.'],
    technologies: ['TypeScript', 'PostgreSQL'],
  }],
  education: [{
    degree: 'BSc',
    institution: 'Sample University',
    endDate: '2022',
    highlights: ['Completed a capstone on accessible data visualization.'],
  }],
  projects: [{
    name: 'Service Dashboard',
    description: 'Built a searchable dashboard.',
    highlights: ['Added filters for weekly service reports.'],
    technologies: ['React'],
    url: 'https://example.invalid/projects',
  }],
  certifications: [],
  languages: [{ language: 'English', proficiency: 'fluent' as const }],
};

describe('Resume templates', () => {
  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('renders nested sections in $name', template => {
    const html = buildHtml(template, sampleResume);
    expect(html).toContain('Northline &amp; Co.');
    expect(html).toContain('<li>Built dashboards for the support team.</li>');
    expect(html).toContain('<li>Completed a capstone on accessible data visualization.</li>');
    expect(html).toContain('TypeScript, PostgreSQL');
    expect(html).not.toContain('{{');
    expect(html).not.toContain('<h2>Certifications</h2>');
    expect([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map(match => match[1]).filter(heading => !['Contact', 'Languages'].includes(heading)))
      .toEqual(['Professional Summary', expect.stringMatching(/Experience$/), 'Projects', 'Skills', 'Education']);
  });

  it('escapes document text and excludes unsafe link schemes', () => {
    const html = buildHtml(DEFAULT_RESUME_TEMPLATE, {
      ...sampleResume,
      basics: { name: '<Morgan>', website: 'javascript:example' },
    });
    expect(html).toContain('<h1>&lt;Morgan&gt;</h1>');
    expect(html).not.toContain('javascript:example');
    expect(html).toContain('2022 – Present');
  });

  const browser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
  it.runIf(existsSync(browser))('keeps long documents on multiple correctly sized pages', async () => {
    const resume = {
      ...sampleResume,
      experience: Array.from({ length: 24 }, () => sampleResume.experience[0]),
    };
    try {
      const buffer = await exportHtmlToPdf(buildHtml(DEFAULT_RESUME_TEMPLATE, resume), { pageSize: 'Letter' });
      const pages = (await PDFDocument.load(buffer)).getPages();
      expect(pages.length).toBeGreaterThan(1);
      expect(pages[0].getSize()).toEqual({ width: 612, height: 792 });
    } finally {
      await shutdownBrowserPool();
    }
  }, 20_000);
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe.runIf(Boolean(process.env.MONGODB_URI))('Resume generation API', () => {
  const ownerId = new Types.ObjectId().toString();
  const token = signAccessToken({ sub: ownerId, email: 'resume-test@example.invalid' });
  const otherToken = signAccessToken({ sub: new Types.ObjectId().toString(), email: 'other@example.invalid' });
  const replies: unknown[] = [];
  const prompts: string[] = [];
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    prompts.push(Buffer.concat(chunks).toString());
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: { content: JSON.stringify(replies.shift() ?? {}) } }));
  });
  let api: Server;
  let base: string;

  beforeAll(async () => {
    vi.stubEnv('OLLAMA_BASE_URL', await listen(model));
    await connectDB();
    api = createServer(createApp());
    base = await listen(api);
    await setSetting(ownerId, 'cv_tailor_ats_correction', 'true');
  });

  afterAll(async () => {
    await Promise.all([api, model].filter(Boolean).map(server =>
      new Promise<void>(resolve => server.close(() => resolve())),
    ));
    await closeDB();
    vi.unstubAllEnvs();
  });

  const request = (path: string, body?: unknown, bearer = token) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${bearer}`, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });

  async function poll(runId: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await request(`/api/resumes/tailor/result/${runId}`);
      expect(response.status).toBe(200);
      const result: { status: string; error?: string; result: TailoredResumeResponse } = await response.json();
      if (result.status === 'completed' || result.status === 'failed') return result;
      await delay(30);
    }
    throw new Error('Resume job did not finish');
  }

  it('honors tailoring options, keeps the source snapshot and exports the reviewed content', async () => {
    const original = await Packer.toBuffer(new Document({
      sections: [{ children: [
        new Paragraph('Morgan Chen'),
        new Paragraph('Northline & Co. | Software Developer'),
        new Paragraph('Technologies: TypeScript, PostgreSQL'),
        new Paragraph('Built dashboards for the support team.'),
        new Paragraph('Skills'),
        new Paragraph('Programming Languages: TypeScript'),
        new Paragraph('Backend & Databases: PostgreSQL'),
      ] }],
    }));
    const upload = new FormData();
    upload.set('file', new Blob([new Uint8Array(original)], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }), 'resume.docx');
    const uploaded = await request('/api/documents/upload?type=resume', upload);
    expect(uploaded.status).toBe(201);
    const { id: baseResumeId } = await uploaded.json();

    const createdJob = await request('/api/jobs', {
      title: 'Software Engineer',
      description: 'Build accessible dashboards with TypeScript and Kubernetes.',
    });
    expect(createdJob.status).toBe(201);
    const { job: { id: jobId } } = await createdJob.json();
    const match = await MatchReport.create({
      ownerId, jobId, resumeId: baseResumeId, provider: 'ollama', modelName: 'test', promptVersion: 'test',
      matchScore: 80, matchReport: { fitSummary: 'Focus on dashboards' }, resumeChecksum: 'resume', jdChecksum: 'job',
      status: 'complete', generatedAt: new Date(),
    });
    const templates = await request('/api/resumes/templates/resume');
    expect((await templates.json()).map((template: { name: string }) => template.name)).toEqual([DEFAULT_RESUME_TEMPLATE.name]);
    const { htmlTemplate, cssTemplate } = PROFESSIONAL_RESUME_TEMPLATE;
    const custom = await request('/api/resumes/templates/resume', {
      name: 'Saved custom resume', htmlTemplate, cssTemplate,
    });
    expect(custom.status).toBe(201);
    const { id: templateId } = await custom.json();

    const rewritten = 'Developed dashboards for the support team.';
    const corrected = 'Developed support team dashboards.';
    replies.push(
      { ...sampleResume, skills: [{ name: 'Programming Languages', level: 'advanced' }], experience: [
        { ...sampleResume.experience[0], company: 'northline & co.', technologies: ['Kubernetes'] },
      ] },
      { fitScore: 8, missingKeywords: [], analysis: 'Relevant experience' },
      { summary: 'Developer with dashboard experience.', experience: [{ bullets: [rewritten], description: 'Migrated to Kubernetes and reduced costs by 30%.' }],
        skills: ['TypeScript', 'Unsupported Skill'] },
      { overallScore: 60 }, // Valid JSON with missing scores must be retried.
      {
        formatScore: 75, keywordScore: 80, semanticScore: 90,
        flags: [{ type: 'vague_bullet', severity: 'warning', message: 'Shorten the bullet.' }],
      },
      { resume: { experience: [{ company: 'Northline & Co.', title: 'Software Developer', highlights: [corrected] }] } },
      { formatScore: 75, keywordScore: 80, semanticScore: 90, flags: [] },
    );
    const response = await request('/api/resumes/tailor/async', {
      baseResumeId, jobId, templateId, matchReportId: match.id, instructions: 'Emphasize internal tooling.',
    });
    expect(response.status).toBe(202);
    const { runId } = await response.json();
    const finished = await poll(runId);
    expect(finished.error).toBeUndefined();
    const result = finished.result;
    expect((await poll(runId)).result.generatedDocumentId).toBe(result.generatedDocumentId);
    expect(prompts.some(prompt => prompt.includes('Emphasize internal tooling.') && prompt.includes('Focus on dashboards'))).toBe(true);
    expect(result.originalCanonicalResume.experience[0].highlights).toEqual(sampleResume.experience[0].highlights);
    expect(result.canonicalResume.experience[0].highlights).toEqual([corrected]);
    expect(result.canonicalResume.skills.map(skill => skill.name)).toEqual(['TypeScript', 'PostgreSQL']);
    expect(result.canonicalResume.experience[0]).toMatchObject({ company: 'Northline & Co.', technologies: ['PostgreSQL', 'TypeScript'] });
    expect(result.changes).toContainEqual(expect.objectContaining({ original: sampleResume.experience[0].highlights[0], proposed: corrected }));
    expect(result.stages?.ats?.overallScore).toBe(83);
    expect(result.stages?.keywordCoverage?.keywords).toEqual([
      { keyword: 'Kubernetes', source: null, draft: null },
      { keyword: 'TypeScript', source: { section: 'Skills', excerpt: 'TypeScript' }, draft: { section: 'Skills', excerpt: 'TypeScript' } },
    ]);
    expect(result.canonicalResume.experience[0].description).toBe('');
    expect(result.warnings).toContain('Some proposed edits were left out to preserve job terms and claims supported by your resume.');
    expect(result.stages?.corrections).toHaveLength(1);
    expect(result.htmlPreview).toContain('class="resume-grid"');

    const docPath = `/api/resumes/generated/${result.generatedDocumentId}`;
    expect((await request(`${docPath}/export`, { format: 'pdf' })).status).toBe(400);
    expect((await request(`${docPath}/approve`, {})).status).toBe(409);
    const unapproved = await (await request(`${docPath}/preview`)).json();
    expect(unapproved.html).toContain(sampleResume.experience[0].highlights[0]);
    expect(unapproved.html).not.toContain(corrected);
    expect((await request(`${docPath}/preview`, undefined, otherToken)).status).toBe(404);
    expect((await request(`/api/resumes/revisions/${result.resumeId}`)).status).toBe(200);
    const approved = await request(`${docPath}/approve`, {
      canonicalResume: { ...result.canonicalResume, experience: result.originalCanonicalResume.experience },
    });
    expect(approved.status).toBe(200);
    expect((await approved.json()).templateId).toBe(templateId);
    const preview = await request(`${docPath}/preview`);
    const { html } = await preview.json();
    expect(html).toContain(sampleResume.experience[0].highlights[0]);
    expect(html).not.toContain(corrected);
    expect(await (await request(`${docPath}/export`, { format: 'html' })).text()).toBe(html);
    const docx = await request(`${docPath}/export`, { format: 'docx' });
    expect(docx.status).toBe(200);
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(await docx.arrayBuffer()) });
    expect(value).toContain('Morgan Chen');
    expect(value).toContain(sampleResume.experience[0].highlights[0]);
    expect(value).not.toContain(corrected);
  }, 15_000);

  it('updates saved system templates and previews legacy documents without template IDs', async () => {
    expect((await request('/api/resumes/templates/resume')).status).toBe(200);
    const template = await ResumeTemplate.findOneAndUpdate(
      { ownerId, name: DEFAULT_RESUME_TEMPLATE.name },
      { $set: { htmlTemplate: '<p>Old layout</p>' } },
      { new: true },
    );
    expect(template).not.toBeNull();
    const legacy = await GeneratedDocument.create({
      ownerId, jobId: new Types.ObjectId(), originalResumeId: new Types.ObjectId(),
      type: 'resume', status: 'approved', canonicalContent: sampleResume,
    });
    const path = `/api/resumes/generated/${legacy.id}`;
    const response = await request(`${path}/preview`);
    expect(response.status).toBe(200);
    expect((await response.json()).html).toContain('<h2>Work Experience</h2>');
    expect((await ResumeTemplate.findById(template?._id))?.htmlTemplate).toBe(DEFAULT_RESUME_TEMPLATE.htmlTemplate);
    expect(await (await request(`${path}/export`, { format: 'html' })).text()).toContain('Morgan Chen');
  });
  it('returns a failed run consistently and allows a retry with identical input', async () => {
    const payload = { baseResumeId: new Types.ObjectId().toString(), jdText: 'Build accessible dashboards.' };
    const startRun = () => request('/api/resumes/tailor/async', payload);
    const response = await startRun();
    expect(response.status).toBe(202);
    const { runId } = await response.json();
    const failure = await poll(runId);
    expect(failure.status).toBe('failed');
    expect(failure.error).toBe('Base resume not found');
    expect(await poll(runId)).toEqual(failure);

    const retry = await startRun();
    expect(retry.status).toBe(202);
    const next = await retry.json();
    expect(next.runId).not.toBe(runId);
    expect((await poll(next.runId)).status).toBe('failed');
  });

});
