import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { Document, ExternalHyperlink, Header, Packer, Paragraph, TextRun } from 'docx';
import mammoth from 'mammoth';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { connectDB, closeDB } from '../src/config/mongodb';
import { MatchReport } from '../src/modules/ai/ai.model';
import { extractText } from '../src/modules/documents/document.service';
import { Resume, TECHNICAL_RESUME_TEMPLATE, DEFAULT_RESUME_TEMPLATE, GeneratedDocument, PROFESSIONAL_RESUME_TEMPLATE, ResumeTemplate } from '../src/modules/resumes/resume.model';
import { exportHtmlToPdf, shutdownBrowserPool } from '../src/modules/resumes/pdfExport';
import { buildHtml, exportCanonicalResumeToDocx, type TailoredResumeResponse } from '../src/modules/resumes/resume.service';
import { setSetting } from '../src/modules/settings/settings.service';

it('extracts Word contact headers, labelled links and line breaks with the original text', async () => {
  const header = new Header({ children: [new Paragraph({ children: [
    new TextRun('Morgan Chen | '),
    new ExternalHyperlink({ link: 'https://example.org/portfolio', children: [new TextRun('Portfolio')] }),
  ] })] });
  const file = await Packer.toBuffer(new Document({ sections: [{
    headers: { default: header },
    children: [new Paragraph({ children: [new TextRun('Software Developer'), new TextRun({ break: 1, text: 'Aug 2021 – Dec 2023' })] })],
  }] }));
  expect(await extractText(file, 'application/octet-stream', 'resume.docx')).toBe(
    'Morgan Chen | Portfolio https://example.org/portfolio\nSoftware Developer\nAug 2021 – Dec 2023',
  );
});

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
  it('keeps the reviewed voice, headline and experience in Technical HTML and Word exports', async () => {
    const summary = 'I built dashboards for the support team. I worked with TypeScript.';
    const resume = { ...sampleResume, basics: { ...sampleResume.basics, headline: 'Software Developer', summary },
      awards: [{ name: 'Design Challenge', issuer: 'College', description: 'Selected for the regional final.' }] };
    const html = buildHtml(TECHNICAL_RESUME_TEMPLATE, resume);
    expect(html).toContain('#00675e');
    expect(html).toContain('class="headline">Software Developer');
    const buffer = await exportCanonicalResumeToDocx(resume, {}, TECHNICAL_RESUME_TEMPLATE.name);
    const { value } = await mammoth.extractRawText({ buffer });
    for (const text of [html, value]) {
      expect(text).toContain(summary);
      expect(text).toContain('Selected for the regional final.');
      expect(text.indexOf('Technical Skills')).toBeGreaterThan(text.indexOf(summary));
      expect(text.indexOf('Work Experience')).toBeGreaterThan(text.indexOf('Technical Skills'));
      expect(text).toContain('Built dashboards for the support team.');
    }
  });

  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('cleans repeated resume wording and groups technical skills in $name', template => {
    const html = buildHtml(template, {
      ...sampleResume,
      basics: { ...sampleResume.basics, summary: 'I bring Salesforce experience. I earned a diploma.' },
      skills: [
        { name: 'LWC', category: 'Platform engineering' }, { name: 'lwc' }, { name: 'Lightning Web Components' },
        { name: 'Agile', category: 'Delivery process' }, { name: ' agile ' },
        { name: 'Batch Apex', category: 'Platform engineering' },
      ],
      experience: [{
        ...sampleResume.experience[0], description: 'Built reports. Maintained existing integrations.',
        highlights: ['Built&#x20;reports.', 'Built reports.'],
      }],
    });
    expect(html.match(/Built reports\./g)).toHaveLength(1);
    expect(html).toContain('Maintained existing integrations.');
    const groups = ['Platform engineering:</strong> LWC, Batch Apex', 'Delivery process:</strong> Agile'];
    groups.forEach((group, index) => expect(html.indexOf(group)).toBeGreaterThan(index ? html.indexOf(groups[index - 1]) : -1));
    expect(html).toContain('I bring Salesforce experience. I earned a diploma.');
    expect(html).not.toContain('#x20;');
  });

  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('prints the title and company once in $name', template => {
    const title = 'Front-End Developer Intern';
    const html = buildHtml(template, { ...sampleResume, experience: [{
      ...sampleResume.experience[0], title, company: `${title}, Lucent Innovations`,
    }] });
    expect(html).toMatch(/<h3[^>]*>Front-End Developer Intern, Lucent Innovations<\/h3>/);
    expect(html.match(/Front-End Developer Intern/g)).toHaveLength(1);
  });

  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('renders nested sections in $name', template => {
    const html = buildHtml(template, sampleResume);
    expect(html).toContain('Northline &amp; Co.');
    expect(html).toContain('<li>Built dashboards for the support team.</li>');
    expect(html).toContain('<li>Completed a capstone on accessible data visualization.</li>');
    expect(html).toMatch(/<h3[^>]*>BSc<\/h3>\s*<p[^>]*>Sample University<\/p>/);
    expect(html).toContain('TypeScript, PostgreSQL');
    expect(html).not.toContain('{{');
    expect(html).not.toContain('<h2>Certifications</h2>');
    expect([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map(match => match[1]).filter(heading => !['Contact', 'Languages'].includes(heading)))
      .toEqual(template === DEFAULT_RESUME_TEMPLATE
        ? ['Professional Summary', 'Technical Skills', 'Work Experience', 'Projects', 'Education']
        : ['Professional Summary', expect.stringMatching(/Experience$/), 'Projects', 'Skills', 'Education']);
  });

  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('renders work experience as bullets with full stops in $name', template => {
    const [role] = sampleResume.experience;
    const html = buildHtml(template, { ...sampleResume, experience: [
      { ...role, description: 'Maintained internal tools.\nSupported monthly audits', highlights: ['• Built reports', 'Reviewed releases!', 'Filed notes.', ''] },
      { ...role, title: 'Analyst', description: 'Reconciled quarterly invoices', highlights: [] },
    ] });

    for (const text of ['Maintained internal tools.', 'Supported monthly audits.', 'Built reports.',
      'Reviewed releases.', 'Filed notes.', 'Reconciled quarterly invoices.']) {
      expect(html).toContain(`<li>${text}</li>`);
    }
  });

  it.each([DEFAULT_RESUME_TEMPLATE, PROFESSIONAL_RESUME_TEMPLATE])('renders repeated education once in $name', template => {
    const html = buildHtml(template, { ...sampleResume, education: [
      { institution: 'Example College', degree: 'Diploma in Computing, Example College', fieldOfStudy: 'Computing', endDate: '2023', highlights: ['Example College', 'Diploma in Computing'] },
      { institution: 'EXAMPLE COLLEGE', degree: 'Diploma', fieldOfStudy: 'Computing', endDate: '2023', highlights: [] },
      { institution: 'Example College', degree: 'Diploma', fieldOfStudy: 'Computing', endDate: '2025', highlights: [] },
      { institution: 'Example College', degree: '', highlights: [] },
    ] });
    expect(html.match(/<h3[^>]*>Diploma(?: in|,) Computing<\/h3>\s*<p[^>]*>Example College<\/p>/g)).toHaveLength(2);
    expect(html.match(/Example College/gi)).toHaveLength(2);
    expect(html).not.toContain('Computing, Computing');
    expect(html).not.toContain('<li>Diploma in Computing</li>');
    expect(html).toContain('2023');
    expect(html).toContain('2025');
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
  it.runIf(existsSync(browser)).each([DEFAULT_RESUME_TEMPLATE, TECHNICAL_RESUME_TEMPLATE])('exports one selectable Letter page with ordered links in $name', async template => {
    const html = buildHtml(template, {
      ...sampleResume,
      basics: { ...sampleResume.basics, headline: 'Full Stack Developer', github: 'https://github.com/example' },
      education: ['First College', 'Second College', 'Third College'].map(institution => ({
        institution, degree: 'Diploma', highlights: [],
      })),
      projects: [{ ...sampleResume.projects[0], name: 'i-Bill', url: 'https://github.com/example/i-bill' }],
      awards: [{ name: 'Smart India Hackathon recognition', issuer: '' }],
    }).replace('>https://github.com/example/i-bill</a>', '>Repository</a>');
    try {
      const buffer = await exportHtmlToPdf(html);
      const pages = (await PDFDocument.load(buffer)).getPages();
      expect(pages).toHaveLength(1);
      expect(pages[0].getSize()).toEqual({ width: 612, height: 792 });
      const extracted = await extractText(Uint8Array.from(buffer), 'application/pdf');
      const expectedOrder = ['Full Stack Developer', 'Professional Summary', 'Technical Skills', 'Work Experience',
        'i-Bill', 'Repository https://github.com/example/i-bill', 'First College', 'Second College', 'Third College',
        'Achievements and Recognition', 'Smart India Hackathon recognition'];
      let cursor = -1;
      for (const phrase of expectedOrder) {
        const next = extracted.toLowerCase().indexOf(phrase.toLowerCase(), cursor + 1);
        expect(next, phrase).toBeGreaterThan(cursor);
        cursor = next;
      }
    } finally {
      await shutdownBrowserPool();
    }
  }, 20_000);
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
  let nextModelStatus = 200;
  let holdModel: Promise<void> | undefined;
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    prompts.push(Buffer.concat(chunks).toString());
    if (holdModel) {
      await holdModel;
      res.end(JSON.stringify({ message: { content: '{"edits":[]}' } }));
      return;
    }
    res.statusCode = nextModelStatus;
    nextModelStatus = 200;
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
      const result: { status: string; error?: string; watch?: import('@jobnavigator/shared').ResumeWatch; result: TailoredResumeResponse } = await response.json();
      if (result.status === 'completed' || result.status === 'failed') return result;
      await delay(30);
    }
    throw new Error('Resume job did not finish');
  }

  it('runs Autopilot on a saved job, protects active drafts and resumes from the best saved content', async () => {
    const job = await request('/api/jobs', { title: 'Web Developer', description: 'Required: HTML, Quality assurance' });
    const { job: { id: jobId } } = await job.json();
    const bullet = 'Built HTML storefronts and tested checkout changes.';
    const replacement = 'Built HTML storefronts and performed quality assurance on checkout changes.';
    const source = {
      ...sampleResume, basics: { ...sampleResume.basics, summary: 'Developer building storefronts with HTML.' },
      skills: [{ name: 'HTML', category: 'Web' }], projects: [],
      experience: [{ ...sampleResume.experience[0], technologies: [], highlights: [bullet] }],
    };
    const base = await Resume.create({ ownerId, name: 'Autopilot test', template: 'Standard', jsonData: source });
    const input = { baseResumeId: base.id, jobId, autopilot: true };
    expect((await request('/api/resumes/tailor/async', { ...input, editorOnly: true })).status).toBe(400);
    let release!: () => void;
    holdModel = new Promise<void>(resolve => { release = resolve; });
    try {
      const launch = await request('/api/resumes/tailor/async', input);
      expect(launch.status).toBe(202);
      const result = await poll((await launch.json()).runId);
      expect(result.error).toBeUndefined();
      const path = '/api/resumes/generated/' + result.result.generatedDocumentId;
      const pilot = path + '/autopilot';
      const get = async () => (await request(pilot)).json();
      const { progress } = await get();
      expect(progress.status).toBe('running');
      await vi.waitFor(async () => expect((await get()).progress.activity.at(-1)).toMatchObject({
        kind: 'request', message: expect.stringContaining('Quality assurance'),
      }));
      expect((await request(pilot, undefined, otherToken)).status).toBe(404);
      const command = { runId: progress.id, action: 'pause' };
      expect((await request(pilot, command, otherToken)).status).toBe(404);
      expect((await request(pilot, { action: 'start', draft: source })).status).toBe(409);
      expect((await request(pilot, command)).status).toBe(200);
      expect((await get()).progress.status).toBe('paused');
      expect((await request(path + '/approve', { canonicalResume: source })).status).toBe(409);
      expect((await request(pilot, { ...command, action: 'resume' })).status).toBe(200);
      expect((await request(pilot, { ...command, action: 'stop' })).status).toBe(200);
      expect((await get()).progress.status).toBe('stopped');
      const stopped = (await get()).progress.activity;
      expect(stopped.map((entry: { kind: string }) => entry.kind)).toEqual(expect.arrayContaining(['paused', 'resumed']));
      expect(stopped.at(-1).kind).toBe('stopped');
      holdModel = undefined;
      release();
      replies.push({ bad: 'Do not include this raw response' }, { edits: [{ id: 'experience0.0', text: replacement }] });
      const current = { ...source, basics: { ...source.basics, location: 'Hamilton, ON' } };
      const started = await request(pilot, { action: 'start', draft: current });
      expect(started.status).toBe(200);
      expect((await request(pilot, command)).status).toBe(404);
      await vi.waitFor(async () => expect((await get()).progress.status).not.toBe('running'), { timeout: 4000 });
      const final = await get();
      expect(final.progress.status).toBe('target');
      expect(final.progress.activity.at(-1).kind).toBe('finished');
      expect(final.progress.activity).toContainEqual(expect.objectContaining({ kind: 'retry' }));
      expect(JSON.stringify(final.progress.activity)).not.toContain('Do not include this raw response');
      expect(final.progress.score).toBeGreaterThanOrEqual(80);
      expect(final.originalCanonicalResume.experience[0].highlights).toEqual([bullet]);
      expect(final.canonicalResume.basics.location).toBe('Hamilton, ON');
      expect(final.canonicalResume.experience[0].highlights).toEqual([replacement]);
      expect((await Resume.findById(base.id))?.jsonData).toEqual(source);
      const stored = await GeneratedDocument.findById(result.result.generatedDocumentId);
      expect(stored?.status).toBe('draft');
      expect(stored?.canonicalContent).toEqual(final.canonicalResume);
      expect(stored?.autopilot).toBeUndefined();
      const list = await (await request('/api/resumes/generated?jobId=' + jobId)).json();
      expect(list[0].hasAutopilot).toBe(true);
      expect(list[0]).not.toHaveProperty('autopilot');
      const { revisions } = await (await request('/api/resumes/revisions/' + final.resumeId)).json();
      expect(revisions[0].canonicalResume).toEqual(final.canonicalResume);
      expect((await request(path + '/approve', { canonicalResume: final.canonicalResume,
        confirmedCorrections: [{ field: 'basics.location', before: source.basics.location, after: 'Hamilton, ON' }] })).status).toBe(200);
      expect((await request(pilot, { action: 'start', draft: current })).status).toBe(404);
      expect((await (await request(path)).json()).autopilotLog).toEqual(final.progress.activity);
      expect((await request(path, undefined, otherToken)).status).toBe(404);
    } finally {
      holdModel = undefined;
      release();
      replies.length = 0;
    }
  }, 12000);

  it('opens the source for editing, reuses the parse across jobs and invalidates it after replacing the file', async () => {
    const upload = async (line: string) => {
      const file = await Packer.toBuffer(new Document({ sections: [{ children: [
        new Paragraph('Morgan Chen'), new Paragraph('Northline & Co. | Software Developer'), new Paragraph(line),
      ] }] }));
      const data = new FormData();
      data.set('file', new Blob([new Uint8Array(file)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }), 'editor.docx');
      const response = await request('/api/documents/upload?type=resume', data);
      expect(response.status).toBe(201);
      return (await response.json()).id;
    };
    const baseResumeId = await upload('Built dashboards for the support team.');
    const open = async (jdText: string) => {
      const response = await request('/api/resumes/tailor/async', { baseResumeId, jdText, editorOnly: true });
      const { runId } = await response.json();
      const finished = await poll(runId);
      expect(finished.error).toBeUndefined();
      expect(finished.result.changes).toEqual([]);
      expect(finished.result.canonicalResume).toEqual(finished.result.originalCanonicalResume);
      expect(Object.keys(finished.result.stages!)).toEqual(['keywordCoverage']);
      return finished.result;
    };
    const before = prompts.length;
    replies.push(sampleResume);
    const first = await open('Build dashboards with TypeScript.');
    expect(prompts).toHaveLength(before + 1);
    expect(prompts.at(-1)).toContain('resume parser');
    expect(first.canonicalResume.experience[0].highlights).toEqual(['Built dashboards for the support team.']);
    const second = await open('Manage Docker containers.');
    expect(prompts).toHaveLength(before + 1);
    expect(second.generatedDocumentId).not.toBe(first.generatedDocumentId);
    expect(second.stages?.keywordCoverage?.keywords.map(item => item.keyword)).toContain('Docker');
    expect(second.canonicalResume).toEqual(first.canonicalResume);
    const changed = 'Maintained billing reports.';
    expect(await upload(changed)).toBe(baseResumeId);
    replies.push({ ...sampleResume, experience: [{ ...sampleResume.experience[0], highlights: [changed] }] });
    const updated = await open('Manage Docker containers.');
    expect(prompts).toHaveLength(before + 2);
    expect(updated.canonicalResume.experience[0].highlights).toEqual([changed]);
  });

  it('honors tailoring options, keeps the source snapshot and exports the reviewed content', async () => {
    const original = await Packer.toBuffer(new Document({
      sections: [{ children: [
        new Paragraph('Morgan Chen'),
        new Paragraph('Northline & Co. | Software Developer'),
        new Paragraph('Technologies: TypeScript, PostgreSQL'),
        new Paragraph('Built dashboards for the support team.'),
        new Paragraph('Skills'),
        new Paragraph('Programming Languages: TypeScript'),
        new Paragraph('Databases: SQLite'),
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
      description: 'Build accessible dashboards with TypeScript and Kubernetes. PostgreSQL is required.',
    });
    expect(createdJob.status).toBe(201);
    const { job: { id: jobId } } = await createdJob.json();
    const match = await MatchReport.create({
      ownerId, jobId, resumeId: baseResumeId, provider: 'ollama', modelName: 'test', promptVersion: 'test',
      matchScore: 80, matchReport: { fitSummary: 'Focus on dashboards' }, resumeChecksum: 'resume', jdChecksum: 'job',
      status: 'complete', generatedAt: new Date(),
    });
    const templates = await request('/api/resumes/templates/resume');
    expect((await templates.json()).map((template: { name: string }) => template.name)).toEqual([DEFAULT_RESUME_TEMPLATE.name, TECHNICAL_RESUME_TEMPLATE.name]);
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
        { ...sampleResume.experience[0], company: undefined, technologies: ['Kubernetes'] },
      ] },
      { fitScore: 8, missingKeywords: [], analysis: 'Relevant experience' },
      { summary: 'I built dashboards for the support team.', experience: [{ bullets: [rewritten], description: 'Migrated to Kubernetes and reduced costs by 30%.' }],
        skills: { Frontend: ['TypeScript', 'PostgreSQL', 'Unsupported Skill'] } },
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
    expect(result.canonicalResume.basics.summary).toBe('I built dashboards for the support team.');
    expect(result.canonicalResume.experience[0].highlights).toEqual([corrected]);
    const skills = [{ name: 'TypeScript', category: 'Programming Languages' }, { name: 'SQLite', category: 'Databases' }];
    expect(result.originalCanonicalResume.skills).toEqual(skills);
    expect(result.canonicalResume.skills).toEqual(skills);
    expect(result.canonicalResume.experience[0]).toMatchObject({ company: 'Northline & Co.', technologies: ['TypeScript', 'PostgreSQL'] });
    expect(result.changes).toContainEqual(expect.objectContaining({ original: sampleResume.experience[0].highlights[0], proposed: corrected }));
    expect(result.stages?.ats?.keywordScore).toBe(67);
    expect(result.stages?.ats?.overallScore).toBe(78);
    expect(result.stages?.keywordCoverage?.keywords).toEqual([
      { keyword: 'Kubernetes', priority: 'Medium', source: null, draft: null },
      { keyword: 'PostgreSQL', priority: 'Critical', source: { section: 'Work Experience', excerpt: 'PostgreSQL' }, draft: { section: 'Work Experience', excerpt: 'PostgreSQL' } },
      { keyword: 'TypeScript', priority: 'Medium', source: { section: 'Skills', excerpt: 'TypeScript' }, draft: { section: 'Skills', excerpt: 'TypeScript' } },
    ]);
    expect(result.canonicalResume.experience[0].description).toBe('');
    expect(result.warnings).toContain('Some proposed edits were left out to preserve job terms and claims supported by your resume.');
    expect(result.stages?.corrections).toHaveLength(1);
    expect(result.htmlPreview).toContain('class="resume-grid"');
    expect(result.htmlPreview).toContain('Software Developer, Northline &amp; Co.');

    const docPath = `/api/resumes/generated/${result.generatedDocumentId}`;
    const sectionPath = `${docPath}/section-suggestion`;
    replies.push({ text: 'Built billing interfaces.' }, { text: 'Maintained invoicing applications.' });
    const summary = await request(sectionPath, {
      kind: 'summary', original: '', targetTitle: 'Web Developer', facts: '',
      evidence: 'Built interactive forms with HTML, CSS and JavaScript.',
      jdText: 'Web Developer. Required skills: AJAX, CSS, HTML, JavaScript and testing.',
    });
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({
      text: expect.stringContaining('HTML, CSS and JavaScript'), notice: expect.stringContaining('Review'),
    });
    const sectionInput = { kind: 'bullet', original: '', facts: 'used Docker run reporting service local', keyword: 'Docker' };
    expect((await request(sectionPath, sectionInput, otherToken)).status).toBe(404);
    replies.push({ text: 'Built dashboards with Kubernetes.' });
    const jdEdit = await request(sectionPath, {
      kind: 'bullet', original: 'Built dashboards for the support team.', facts: '',
      jdText: 'The role requires dashboards and Kubernetes experience.',
    });
    expect(jdEdit.status).toBe(200);
    expect((await jdEdit.json()).text).toContain('Kubernetes');
    expect(JSON.parse(JSON.parse(prompts.at(-1)!).messages[1].content)).toMatchObject({
      jdText: 'The role requires dashboards and Kubernetes experience.',
      facts: '',
    });
    replies.push({ text: 'Ran the reporting service locally using Docker.' });
    expect(await (await request(sectionPath, sectionInput)).json()).toEqual({ text: 'Ran the reporting service locally using Docker.' });
    replies.push({ bullets: ['Used Docker to run the reporting service locally.', 'Another alternative.'] });
    const experience = await request(sectionPath, {
      kind: 'bullet', experienceAction: 'generate', keyword: 'Docker', original: '', facts: '',
      role: 'Developer', jdText: 'Maintain Docker services.',
    });
    expect(experience.status).toBe(200);
    expect(await experience.json()).toEqual({ text: 'Used Docker to run the reporting service locally.' });
    replies.push({ text: 'Ran the reporting service locally using Docker.' });
    const selectedKeyword = await request(sectionPath, { ...sectionInput, facts: '', evidence: 'Built reports.' });
    expect(selectedKeyword.status).toBe(200);
    expect((await selectedKeyword.json()).text).toContain('Docker');
    replies.push({ text: 'Ran the reporting service locally using Docker.' });
    expect(await (await request(sectionPath, { ...sectionInput, facts: '', evidence: sectionInput.facts })).json())
      .toEqual({ text: 'Ran the reporting service locally using Docker.' });
    replies.push({ text: 'Used Docker to reduce hosting costs by 50%.' }, { text: 'Used Docker to reduce hosting costs by 50%.' });
    expect((await request(sectionPath, sectionInput)).status).toBe(422);
    const notesForNewBullet = {
      ...sectionInput, evidence: 'Built reports with SQL.', existingWording: '- Built reports with SQL.',
    };
    replies.push({ text: 'Built reports with SQL. Ran the reporting service locally using Docker.' });
    const newBullet = await request(sectionPath, notesForNewBullet);
    expect(await newBullet.json()).toEqual({ text: 'Ran the reporting service locally using Docker.' });
    const submittedNotes = JSON.parse(JSON.parse(prompts.at(-1)!).messages[1].content);
    expect(submittedNotes).toMatchObject({ evidence: '', existingWording: notesForNewBullet.existingWording });
    const regenerate = { ...notesForNewBullet, previousSuggestions: ['Ran the reporting service locally using Docker.'] };
    replies.push(
      { text: 'Ran the reporting service locally using Docker!' },
      { text: 'Used Docker to run the reporting service locally.' },
    );
    expect(await (await request(sectionPath, regenerate)).json())
      .toEqual({ text: 'Used Docker to run the reporting service locally.' });
    const retryPrompt = JSON.parse(prompts.at(-1)!).messages;
    expect(retryPrompt[0].content).toContain('repeated a prior suggestion');
    expect(JSON.parse(retryPrompt[1].content)).toMatchObject({
      previousSuggestions: regenerate.previousSuggestions, facts: regenerate.facts, evidence: '',
    });
    replies.push(
      { text: 'Built reports with SQL and ran the reporting service locally using Docker.' },
      { text: 'Ran the reporting service locally using Docker.' },
    );
    expect(await (await request(sectionPath, notesForNewBullet)).json())
      .toEqual({ text: 'Ran the reporting service locally using Docker.' });
    replies.push({ text: 'Built reports with SQL.' });
    const duplicateBullet = await request(sectionPath, notesForNewBullet);
    expect(duplicateBullet.status).toBe(422);
    expect((await duplicateBullet.json()).error).toContain('select the existing bullet to update it');
    replies.push({ text: [] }, { text: [] });
    const invalidWording = await request(sectionPath, sectionInput);
    expect(invalidWording.status).toBe(422);
    expect((await invalidWording.json()).error).toContain('unusable wording');
    nextModelStatus = 404;
    const unavailableModel = await request(sectionPath, sectionInput);
    expect(unavailableModel.status).toBe(503);
    expect((await unavailableModel.json()).error).toContain('model selected for resume tailoring is installed');
    const wholeEntry = { kind: 'section', original: '- Built SQL reports for 20 users.\n- Built SQL reports for 20 users.', facts: '' };
    replies.push({ text: '- Created SQL reports for 20 users.' });
    expect(await (await request(sectionPath, wholeEntry)).json()).toEqual({ text: '- Created SQL reports for 20 users.' });
    replies.push({ text: '- Created reports for 20 users.' }, { text: '- Created reports for 20 users.' });
    expect((await request(sectionPath, wholeEntry)).status).toBe(422);
    expect((await request(`${docPath}/export`, { format: 'pdf' })).status).toBe(400);
    expect((await request(`${docPath}/approve`, {})).status).toBe(409);
    const unapproved = await (await request(`${docPath}/preview`)).json();
    expect(unapproved.html).toContain(sampleResume.experience[0].highlights[0]);
    expect(unapproved.html).not.toContain(corrected);
    expect(unapproved.html).not.toContain('using Docker.');
    expect((await request(`${docPath}/preview`, undefined, otherToken)).status).toBe(404);
    expect((await request(`/api/resumes/revisions/${result.resumeId}`)).status).toBe(200);
    const invalidApproval = await request(`${docPath}/approve`, { canonicalResume: {
      ...result.canonicalResume, education: [],
    } });
    expect(invalidApproval.status).toBe(422);
    expect((await invalidApproval.json()).error).toContain('Restore the documented institution');
    const approved = await request(`${docPath}/approve`, {
      canonicalResume: {
        ...result.canonicalResume,
        basics: { ...result.canonicalResume.basics, name: 'Morgan A. Chen' },
        experience: result.originalCanonicalResume.experience.map(role => ({ ...role, description: 'Built&#x20;dashboards for the support team.' })),
        skills: [...result.canonicalResume.skills, { name: 'LWC', category: 'Platform engineering' }, { name: 'lwc' }],
      },
      confirmedCorrections: [{ field: 'basics.name', before: 'Morgan Chen', after: 'Morgan A. Chen' }],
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
    expect(value).toContain('Morgan A. Chen');
    expect(value).toContain('Software Developer, Northline & Co.');
    expect(value).toContain(sampleResume.experience[0].highlights[0]);
    expect(value.match(/Built dashboards for the support team\./g)).toHaveLength(1);
    expect(value).toContain('Platform engineering: LWC');
    expect(value).not.toContain('#x20;');
    expect(value).not.toContain(corrected);
    if (existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath())) {
      try {
        const pdf = await request(`${docPath}/export`, { format: 'pdf' });
        expect(pdf.status).toBe(200);
        const text = await extractText(new Uint8Array(await pdf.arrayBuffer()), 'application/pdf');
        expect(text).toContain('Software Developer, Northline & Co.');
        expect(text).toContain(sampleResume.experience[0].highlights[0]);
        expect(text).toContain(sampleResume.education[0].institution);
        expect(text).not.toContain(corrected);
      } finally {
        await shutdownBrowserPool();
      }
    }
  }, 30_000);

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


  it('resumes completed AI steps after interruption and saves one unapproved draft with the source intact', async () => {
    const base = await Resume.create({ ownerId, name: 'Original', isBase: true, template: 'Standard', jsonData: sampleResume });
    const payload = { baseResumeId: base.id, jdText: 'PostgreSQL is required. Build dashboards using TypeScript. Monitor with ZynPlot. Include reporting.', autoTailor: true };
    expect((await request('/api/resumes/tailor/async', { ...payload, editorOnly: true })).status).toBe(400);
    const launch = async () => (await (await request('/api/resumes/tailor/async', payload)).json()).runId;
    const bullet = 'Developed TypeScript reporting dashboards for the support team.';
    replies.push(
      { groups: { 'Storage systems': ['PostgreSQL'], Languages: ['TypeScript'] }, postingSkills: ['ZynPlot', 'reporting', 'InventedTool'] },
      { lines: ['Improved sales by 85%.'] }, { lines: [bullet] },
      { lines: ['Created a searchable dashboard.', 'Added filters to weekly service reports.'] },
      { lines: ['Completed an accessible data visualization capstone.'] },
    );
    // No summary reply on the first run. The retry should skip all completed steps.
    const interrupted = await poll(await launch());
    expect(interrupted.status).toBe('failed');
    const before = prompts.length;
    const text = 'Software developer building internal dashboards with TypeScript and PostgreSQL. Built reporting dashboards for the support team. Added filters to weekly reports.';
    replies.push({ text });
    const id = await launch();
    const finished = await poll(id);
    expect(finished.error).toBeUndefined();
    expect(finished.watch?.checked).toEqual(['Contact details', 'Technical skills', 'Experience 1', 'Projects 1', 'Education 1', 'Professional summary']);
    expect(finished.watch?.excerpt).toBe(text);
    expect(finished.watch?.findings).toContainEqual(expect.objectContaining({ section: 'summary', level: 'review' }));
    expect(prompts.length).toBe(before + 1);
    expect(prompts.at(-1)).toContain(bullet);
    const { canonicalResume, originalCanonicalResume, generatedDocumentId, changes } = finished.result;
    expect(canonicalResume.basics.summary).toBe(text);
    expect(canonicalResume.experience[0].highlights).toEqual([bullet]);
    expect(canonicalResume.skills[0]).toMatchObject({ name: 'PostgreSQL', category: 'Storage systems' });
    const terms = finished.result.stages?.keywordCoverage?.keywords.map(item => item.keyword);
    expect(terms).toEqual(expect.arrayContaining(['ZynPlot', 'reporting']));
    expect(terms).not.toContain('InventedTool');
    expect(canonicalResume.skills).toHaveLength(2);
    expect(changes.map(change => change.section)).toEqual(expect.arrayContaining(['summary', 'skills', 'projects', 'education', 'experience']));
    expect(originalCanonicalResume.experience[0].highlights).toEqual(sampleResume.experience[0].highlights);
    const stored = await GeneratedDocument.findById(generatedDocumentId).select('+sourceFacts').lean();
    expect(stored?.status).toBe('draft');
    expect(stored?.canonicalContent).toEqual(canonicalResume);
    expect(stored?.sourceFacts).toEqual(originalCanonicalResume);
    expect((await request('/api/resumes/tailor/result/' + id, undefined, otherToken)).status).toBe(403);
  });
  it('keeps successful lines across retries and uses the posted title without changing the base', async () => {
    const role = { ...sampleResume.experience[0], highlights: ['Built TypeScript dashboards for support.', 'Updated 3 internal tools.'] };
    const jsonData = { ...sampleResume, projects: [], education: [], experience: [role] };
    const base = await Resume.create({ ownerId, name: 'Partial edits', isBase: true, template: 'Technical', jsonData });
    const first = 'Developed TypeScript dashboards to support internal teams.';
    const second = 'Improved 3 tools for internal users.';
    replies.push(
      { groups: { Development: ['TypeScript', 'PostgreSQL'] } },
      { lines: [first, 'Improved 78 internal tools.'] },
      { lines: ['Changed dashboards.', second] },
      { text: 'Software Engineer who builds dashboards in TypeScript for support teams. Developed internal reporting tools. Helped the team review service data.' },
    );
    const response = await request('/api/resumes/tailor/async', {
      baseResumeId: base.id, jdText: 'Software Engineer\nRequired: TypeScript', autoTailor: true,
    });
    const finished = await poll((await response.json()).runId);
    expect(finished.error).toBeUndefined();
    expect(finished.result.canonicalResume.basics.headline).toBe('Software Engineer');
    expect(finished.result.canonicalResume.experience[0].highlights).toEqual([first, second]);
    expect(finished.result.originalCanonicalResume.experience[0].highlights).toEqual(role.highlights);
  });

  it('preserves original text after malformed entry replies and invented summary metrics', async () => {
    const jsonData = { ...sampleResume, projects: [], education: [] };
    const base = await Resume.create({ ownerId, name: 'Fallback', isBase: true, template: 'Standard', jsonData });
    replies.push({ groups: { Development: ['TypeScript', 'PostgreSQL'] } }, {}, {}, { text: 'Built TypeScript dashboards and cut response times by 80%.' });
    const response = await request('/api/resumes/tailor/async', {
      baseResumeId: base.id, jdText: 'Build TypeScript dashboards.', autoTailor: true,
    });
    const finished = await poll((await response.json()).runId);
    expect(finished.error).toBeUndefined();
    const { canonicalResume, originalCanonicalResume, warnings } = finished.result;
    expect(canonicalResume.experience).toEqual(originalCanonicalResume.experience);
    expect(canonicalResume.basics.summary).toBe(originalCanonicalResume.basics.summary);
    expect(finished.watch?.checked).toContain('Experience 1 · original retained');
    expect(warnings.join(' ')).toContain('new number');
  });

  it('starts from the posting for an empty profile and approves only after a name is supplied', async () => {
    const jdText = 'Map Designer. Build terrain maps using GeoLoom. Three years required.';
    const run = '/api/resumes/tailor/async';
    expect((await request(run, { baseResumeId: 'job-description', jdText, editorOnly: true })).status).toBe(400);
    replies.push({ title: 'Map Designer', goals: ['Build terrain maps', 'invent a degree'],
      skills: [{ name: 'GeoLoom', category: 'Mapping' }, { name: 'ImaginaryTool', category: 'Other' }] });
    const launched = await request(run, { baseResumeId: 'persona', autoTailor: true, jdText });
    const done = await poll((await launched.json()).runId);
    expect(done.error).toBeUndefined();
    const { canonicalResume: draft, generatedDocumentId, suggestedJobSkills } = done.result;
    expect(draft.basics.summary).toContain('build terrain maps');
    expect(draft.basics.summary).not.toContain('degree');
    expect(draft.basics.headline).toBe('Map Designer');
    expect(suggestedJobSkills).toEqual([{ name: 'GeoLoom', category: 'Mapping' }]);
    expect(draft).toMatchObject({ skills: [], experience: [], education: [], projects: [] });
    expect(done.watch?.findings.some(item => item.section === 'contact')).toBe(true);
    const approve = '/api/resumes/generated/' + generatedDocumentId + '/approve';
    expect((await request(approve, { canonicalResume: draft })).status).toBe(422);
    draft.basics.name = 'Morgan Chen';
    draft.basics.email = 'm@example.com';
    draft.skills = suggestedJobSkills!;
    expect((await request(approve, { canonicalResume: draft })).status).toBe(200);
  });

  it('uses posting terms without a base resume if the model returns unusable JSON', async () => {
    const launched = await request('/api/resumes/tailor/async', { autoTailor: true, jdText: 'Tools: ArborFlow, GeoLoom' });
    const done = await poll((await launched.json()).runId);
    expect(done.error).toBeUndefined();
    expect(done.result.canonicalResume.basics.summary).toContain('ArborFlow');
    expect(done.result.warnings.join(' ')).toContain('AI extraction was unavailable');
  });
});
