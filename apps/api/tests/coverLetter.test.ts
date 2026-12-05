import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import mammoth from 'mammoth';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { closeDB, connectDB } from '../src/config/mongodb';
import { MatchReport } from '../src/modules/ai/ai.model';
import { CoverLetterTemplate, DEFAULT_COVER_LETTER_TEMPLATE, GeneratedDocument } from '../src/modules/resumes/resume.model';
import { buildHtml, type GeneratedCoverLetterResponse } from '../src/modules/resumes/resume.service';

it('renders the default business letter as escaped, flowing text', () => {
  const html = buildHtml(DEFAULT_COVER_LETTER_TEMPLATE, {
    header: { senderName: 'Morgan Chen', senderEmail: '', companyName: 'Northline & Co.', date: 'June 3, 2026' },
    salutation: 'Dear Hiring Manager,',
    body: ['I built accessible dashboards.', 'The role at Northline & Co. interests me.'],
    signature: 'Morgan Chen',
  });
  expect(html).toContain('<h1>Morgan Chen</h1>');
  expect(html).toContain('Northline &amp; Co.');
  expect(html).toContain('<p class="paragraph">I built accessible dashboards.</p>');
  expect(html).not.toContain('@page');
  expect(html).not.toContain('{{');
});

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe.runIf(Boolean(process.env.MONGODB_URI))('Cover letter generation', () => {
  const ownerId = new Types.ObjectId();
  const token = signAccessToken({ sub: ownerId.toString(), email: 'letter-test@example.invalid' });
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
  });

  afterAll(async () => {
    await Promise.all([api, model].filter(Boolean).map(server =>
      new Promise<void>(resolve => server.close(() => resolve())),
    ));
    await closeDB();
    vi.unstubAllEnvs();
  });

  const request = (path: string, body?: unknown) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  async function poll(runId: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await request(`/api/resumes/cover-letter/result/${runId}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const result: { status: string; error?: string; result: GeneratedCoverLetterResponse } = await response.json();
      if (result.status === 'completed' || result.status === 'failed') return result;
      await delay(30);
    }
    throw new Error('Cover letter job did not finish');
  }

  it('uses the approved resume with the chosen template and preserves repeatable render results', async () => {
    const job = await request('/api/jobs', {
      title: 'Software Engineer',
      company: 'Northline & Co.',
      description: 'Build accessible dashboards.',
    });
    expect(job.status).toBe(201);
    const { job: { id: jobId } } = await job.json();

    const resume = await GeneratedDocument.create({
      ownerId, jobId, originalResumeId: new Types.ObjectId(), resumeId: new Types.ObjectId(), type: 'resume', status: 'approved',
      canonicalContent: {
        basics: { name: 'Morgan Chen', email: 'morgan@example.invalid', summary: 'Built dashboards for 6 teams.' },
        experience: [{ company: "Earlier Employer Ltd.", title: "Developer", highlights: ["Built dashboards for 6 teams."] }],
      },
    });
    const report = await MatchReport.create({
      ownerId, jobId, resumeId: resume.originalResumeId, provider: 'ollama', modelName: 'test', promptVersion: 'test',
      matchScore: 80, status: 'complete', generatedAt: new Date(), resumeChecksum: 'resume', jdChecksum: 'job',
      matchReport: { fitSummary: 'Emphasize accessible dashboards.' },
    });
    const template = await CoverLetterTemplate.create({
      ownerId, name: 'My custom letter', isSystem: false, isDefault: false,
      htmlTemplate: '<main><h1>{{header.companyName}}</h1>{{#each body}}<p>{{this}}</p>{{/each}}</main>',
      cssTemplate: 'main { color: black; }',
    });
    replies.push(
      { body_paragraphs: ['At Imaginary Employer, I built dashboards for 6 teams.'] },
      { greeting: 'Dear Imaginary Contact,', signature: 'Invented Name', body_paragraphs: ['I built dashboards for 6 teams at @@EMPLOYER_1@@.'] },
    );
    const started = await request('/api/resumes/cover-letter/async', {
      resumeId: resume.id, jobId, templateId: template.id, matchReportId: report.id,
      recipientName: 'Sam Taylor', recipientTitle: 'Recruiting Lead', companyAddress: '100 Northline Avenue',
      instructions: 'Use a straightforward voice.',
    });
    expect(started.status).toBe(202);
    const { runId } = await started.json();

    const finished = await poll(runId);
    expect(finished.status).toBe('completed');
    expect(await poll(runId)).toEqual(finished);
    const { canonicalCoverLetter, generatedDocumentId, htmlPreview } = finished.result;
    expect(canonicalCoverLetter.header).toMatchObject({ senderName: 'Morgan Chen', companyName: 'Northline & Co.', recipientTitle: 'Recruiting Lead', companyAddress: '100 Northline Avenue' });
    expect(canonicalCoverLetter.salutation).toBe('Dear Sam Taylor,');
    expect(canonicalCoverLetter.signature).toBe('Morgan Chen');
    expect(canonicalCoverLetter.body).toEqual(['I built dashboards for 6 teams at Earlier Employer Ltd.']);
    expect(htmlPreview).toBe('<main><h1>Northline &amp; Co.</h1><p>I built dashboards for 6 teams at Earlier Employer Ltd.</p></main>');
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('Use a straightforward voice.');
    expect(prompts[0]).toContain('Emphasize accessible dashboards.');

    const endpoint = `/api/resumes/generated/${generatedDocumentId}`;
    expect((await request(`${endpoint}/approve`, {})).status).toBe(200);
    const preview = await request(`${endpoint}/preview`);
    expect((await preview.json()).html).toEqual(htmlPreview);
    const html = await request(`${endpoint}/export`, { format: 'html' });
    expect(await html.text()).toEqual(htmlPreview);
    const docx = await request(`${endpoint}/export`, { format: 'docx' });
    expect(docx.status).toBe(200);
    const extracted = await mammoth.extractRawText({ buffer: Buffer.from(await docx.arrayBuffer()) });
    expect(extracted.value).toContain('Dear Sam Taylor,');
    expect(extracted.value).toContain('I built dashboards for 6 teams at Earlier Employer Ltd.');
  }, 15_000);

  it('keeps saved layouts while exposing one built-in choice and handles freeform jobs', async () => {
    expect((await request('/api/resumes/templates/cover-letter')).status).toBe(200);
    const saved = await CoverLetterTemplate.findOne({ ownerId, isSystem: true });
    expect(saved).not.toBeNull();
    const retired = await CoverLetterTemplate.create({
      ownerId, isSystem: true, name: 'Retired design', htmlTemplate: '<main>{{header.senderName}}</main>', cssTemplate: 'main{}',
    });
    await CoverLetterTemplate.updateOne({ _id: saved?._id }, { htmlTemplate: '<p>Old layout</p>' });
    const layouts = await (await request('/api/resumes/templates/cover-letter')).json();
    expect(layouts.filter((layout: { isSystem: boolean }) => layout.isSystem)).toHaveLength(1);
    expect(await CoverLetterTemplate.findById(retired._id)).not.toBeNull();
    expect((await CoverLetterTemplate.findById(saved?._id))?.htmlTemplate).toEqual(DEFAULT_COVER_LETTER_TEMPLATE.htmlTemplate);

    const resume = await GeneratedDocument.create({
      ownerId, jobId: new Types.ObjectId(), originalResumeId: new Types.ObjectId(), type: 'resume', status: 'approved',
      canonicalContent: { basics: { name: 'Morgan Chen', summary: 'Build accessible dashboards.' } },
    });
    replies.push({ body_paragraphs: ['I build accessible dashboards.'] });
    const response = await request('/api/resumes/cover-letter/async', { resumeId: resume.id, jdText: 'Build dashboards for customers.' });
    expect(response.status).toBe(202);
    const { runId } = await response.json();
    const generated = await poll(runId);
    expect(generated.status).toBe('completed');
    expect(generated.result.canonicalCoverLetter.header.companyName).toBe('');
    expect(generated.result.canonicalCoverLetter.salutation).toBe('Dear Hiring Manager,');
    expect(await GeneratedDocument.findById(generated.result.generatedDocumentId)).not.toBeNull();
  });
});
