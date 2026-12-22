import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CanonicalResumeSchema, type ApplicationRunView } from '@jobnavigator/shared';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { closeDB, connectDB } from '../src/config/mongodb';
import { getEnv } from '../src/config/env';
import * as fcc from '../src/modules/ai/fccClient';
import * as llm from '../src/modules/ai/llm/llmClient';
import { Job } from '../src/modules/jobs/job.model';
import { OriginalDocument } from '../src/modules/documents/document.model';
import { Persona } from '../src/modules/persona/persona.model';
import { GeneratedDocument } from '../src/modules/resumes/resume.model';
import { Application } from '../src/modules/applications/application.model';
import { ApplicationRun } from '../src/modules/applications/run.model';
import { checkpoint, getApplicationRun, startApplicationRun } from '../src/modules/applications/run.service';
import { claimApplicationStep, processApplicationStep } from '../src/modules/applications/run.worker';
import { exportPackage, postingQuestions } from '../src/modules/applications/run.package';

const content = CanonicalResumeSchema.parse({
  basics: { name: 'Morgan Chen', email: 'morgan@example.org', summary: 'Developer building Salesforce applications.' },
  skills: [{ name: 'Salesforce' }], projects: [{ name: 'CRM', description: 'Built Salesforce applications for internal users.' }],
});
const description = 'Required skills: Salesforce, Apex, LWC, SOQL, JavaScript and Python.\nApplication questions:\nWhat is your email?\nAre you authorized to work in Canada?';
it('leaves personal and consent answers blank', () => {
  const questions = postingQuestions(description + '\nWhat is your desired salary?\nDo you consent to a background check?', content);
  expect(questions.map(q => q.answer)).toEqual(['morgan@example.org', '', '', '']);
});

it('quotes an existing project for experience questions without guessing missing skills or tenure', () => {
  const questions = postingQuestions('Screening questions:\nDescribe your experience with Salesforce.\nDescribe your experience with Apex.\nHow many years of Salesforce experience do you have?', content);
  expect(questions.map(q => q.answer)).toEqual(['Built Salesforce applications for internal users.', '', '']);
});

const isolated = /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(process.env.MONGODB_URI ?? '')
  && process.env.MONGODB_DB_NAME?.startsWith('jobnavigator_test_');
describe.runIf(!!isolated)('Application Autopilot on a disposable database', () => {
  const server = createServer(createApp());
  const user = new Types.ObjectId();
  const owner = user.toString();
  const source = new Types.ObjectId();
  const resumeId = source.toString();
  const token = signAccessToken({ sub: owner, email: 'morgan@example.org' });
  let base: string;
  let failLetters = false;
  let suggestSkippedSkill = false;
  let failedAgent: 'writer' | 'reviewer' | undefined;
  beforeAll(async () => {
    await connectDB();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    base = 'http://127.0.0.1:' + address.port + '/api/applications/';
    const extractedText = 'Morgan Chen Salesforce Apex Developer building Salesforce applications.';
    const sourceHash = createHash('sha256').update('sections-v2\0').update(extractedText).digest('hex');
    await OriginalDocument.collection.insertOne({ _id: source, ownerId: user, documentType: 'resume',
      gridFsFileId: new Types.ObjectId(), originalFilename: 'Morgan.pdf', extractedText,
      textExtractionStatus: 'complete', parsedResume: { sourceHash, content } });
    vi.spyOn(llm, 'callLLMWithJson').mockImplementation(async (messages, _config, options) => {
      if (messages[0].content.includes('Write an illustrative resume')) {
        if (failedAgent === 'writer') throw new Error('Writer unavailable');
        const { roles, posting } = JSON.parse(messages[1].content);
        const includeGaps = posting.includes('SOAP');
        return options!.schema!.parse({
          summary: 'Salesforce developer.', skills: includeGaps ? ['Salesforce', 'Flow', 'REST', 'SOAP API', 'DevOps'] : ['Salesforce'],
          sections: Object.fromEntries(roles.map(({ id }: { id: string }) => [id, [
            includeGaps ? 'Led a Flow rollout with REST and SOAP APIs and cut costs by 30%.' : 'Created Salesforce applications.',
          ]])),
        });
      }
      if (messages[0].content.includes('Independently compare')) {
        if (failedAgent === 'reviewer') throw new Error('Reviewer unavailable');
        const { claims, sources, focus } = JSON.parse(messages[1].content);
        if (focus?.includes('Flow')) {
          const field = sources.find((s: { text: string }) => s.text === 'Flow');
          return options!.schema!.parse({ decisions: {
            c2: { decision: 'skill', sourceId: field.id, quote: field.text },
          } });
        }
        return options!.schema!.parse({ decisions: Object.fromEntries(claims.map(({ id }: { id: string }) => [id, { decision: 'confirm' }])) });
      }
      if (messages[0].content.includes('sentence field')) {
        return options!.schema!.parse({ sentence: 'Used Salesforce Flow, DevOps, REST APIs and SOAP APIs.' });
      }
      const letter = messages[0].content.includes('body_paragraphs');
      if (letter && failLetters) throw new Error('Model offline');
      if (letter && suggestSkippedSkill) {
        suggestSkippedSkill = false;
        return options!.schema!.parse({ body_paragraphs: ['I worked with DevOps and SOAP APIs at my previous job.'] });
      }
      return options!.schema!.parse(letter ? { body_paragraphs: ['I build Salesforce applications for internal users.'] } : { edits: [] });
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await closeDB();
  });

  const call = (path: string, body?: unknown, bearer = token) => fetch(base + path, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
  });
  async function job(url: string, status = 'complete') {
    const id = new Types.ObjectId();
    await Job.collection.insertOne({ _id: id, ownerId: user, title: 'Developer', description,
      isClosed: false, descriptionStatus: status, savedState: 'saved',
      provenance: { source: 'indeed', originalUrl: url }, createdAt: new Date(), updatedAt: new Date() });
    return id.toString();
  }
  async function drain(id: string) {
    for (let i = 0; i < 24; i++) {
      if (!await processApplicationStep()) break;
    }
    return getApplicationRun(owner, id);
  }
  const approve = (run: ApplicationRunView) => ({
    action: 'approve', revision: run.revision, answers: ['morgan@example.org', 'Yes'],
    additional: '', includeLetter: true, format: 'docx',
  });

  it('runs FCC agents from one selection, verifies edits and leaves unknown answers for final review', async () => {
    const jobId = await job('https://example.invalid/agent-test');
    const env = getEnv();
    const enabled = env.FCC_PROXY_ENABLED;
    env.FCC_PROXY_ENABLED = true;
    const client = vi.spyOn(fcc, 'fccClient').mockReturnValue(new fcc.FccClient({
      ...env, FCC_MODEL: 'fixture/one', FCC_FALLBACK_MODELS: '', FCC_BASE_URL: 'http://127.0.0.1:9876/v1',
    }));
    const calls: string[] = [];
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/models?view=messages')) return Response.json({ data: [{ id: 'fixture/one' }] });
      const { messages } = JSON.parse(String(init?.body));
      const prompt = messages[0].content;
      calls.push(prompt);
      const value = prompt.includes('Analyze the job') ? { requirements: ['Required skills: Salesforce', 'Imaginary requirement'] }
        : prompt.includes('priority keywords from') ? { keywords: ['Salesforce', 'invented'] }
        : prompt.includes('stronger action-led') ? { edits: [
          { id: 'summary', text: 'Developer building Salesforce applications for internal users.' },
          { id: 'projects0', text: 'Built Salesforce applications for internal users and saved 50% with AWS.' },
          { id: 'basics.name', text: 'Wrong name' },
        ] }
        : prompt.includes('Independently review') ? { decisions: { summary: 'revert' } }
        : prompt.includes('body_paragraphs') ? { body_paragraphs: [
          'I build Salesforce applications for internal users. I led the global engineering team.',
          'I would welcome an opportunity to discuss the role with you and learn more about the development team, its plans for the coming year and how I could contribute.',
        ] }
        : prompt.includes('verdicts') ? { verdicts: ['keep', 'omit', 'keep'] }
        : { edits: [] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
    });
    try {
      const run = await startApplicationRun(owner, { jobId, resumeId, fcc: true });
      expect((await startApplicationRun(owner, { jobId, resumeId, fcc: true })).id).toBe(run.id);
      const review = await drain(run.id);
      expect(review).toMatchObject({ step: 'review', status: 'review', fcc: true, agents: {
        requirements: ['Required skills: Salesforce'], keywords: ['Salesforce'], reverted: 1,
        edits: { write: { accepted: 1, rejected: 2 } },
      } });
      expect(Object.keys(review.agents!.models)).toEqual(['analyze', 'keywords', 'write', 'optimize', 'humanize', 'verify', 'letter']);
      expect(calls).toHaveLength(8);
      expect(review.agents!.letterCheck).toEqual({ model: 'fixture/one', removed: 1 });
      expect(review.review?.letterHtml).not.toContain('global engineering team');
      expect(review.review?.resumeHtml).not.toMatch(/Wrong name|50%|AWS/);
      expect(review.review?.summary).toBe(content.basics.summary);
      expect(review.review?.letterHtml).toContain('Salesforce');
      expect(review.review?.questions.at(-1)?.answer).toBe('');
      expect(await GeneratedDocument.countDocuments({ jobId })).toBe(0);
      expect(await Application.countDocuments({ jobId })).toBe(0);
    } finally {
      env.FCC_PROXY_ENABLED = enabled;
      request.mockRestore();
      client.mockRestore();
    }
  });

  it('deduplicates across boards, reclaims an expired worker and exports one reviewed package', async () => {
    const jobId = await job('https://boards.greenhouse.io/example/jobs/123?gh_src=test');
    const second = await job('https://job-boards.greenhouse.io/example/jobs/123');
    const [first, again] = await Promise.all([call('runs', { jobId, resumeId }), call('runs', { jobId, resumeId })]);
    const run: ApplicationRunView = await first.json();
    expect(run.status).toBe('running');
    expect((await again.json()).id).toBe(run.id);
    expect((await startApplicationRun(owner, { jobId: second, resumeId })).id).toBe(run.id);
    const path = 'runs/' + run.id;
    const other = signAccessToken({ sub: new Types.ObjectId().toString(), email: 'other@example.org' });
    expect((await call(path, undefined, other)).status).toBe(404);
    expect(await processApplicationStep()).toBe(true);
    const former = await claimApplicationStep();
    expect(former?.step).toBe('reference');
    expect(await claimApplicationStep()).toBeNull();
    await ApplicationRun.updateOne({ _id: run.id }, { leaseUntil: new Date(0) });
    await processApplicationStep();
    await expect(checkpoint(former!, {}, 'Stale write', true)).rejects.toMatchObject({ statusCode: 409 });
    const review = await drain(run.id);
    expect(review.status, review.message).toBe('review');
    expect(review.assisted).toBe(true);
    expect(review.review?.comparison?.passes).toHaveLength(1);
    expect(review.review?.comparison?.passes[0].reference.sections[0].title).toBe('CRM');
    expect(review.original?.keywords.some(k => k.keyword === 'Apex' && k.uploadOnly)).toBe(true);
    expect(review.tailored?.score).toBeLessThan(80);
    expect(review.review?.letterHtml).toContain('Salesforce');
    expect(await GeneratedDocument.countDocuments({ ownerId: user })).toBe(0);
    expect((await call(path, { ...approve(review), answers: ['morgan@example.org', ''] })).status).toBe(400);
    const edit = { action: 'edit', revision: review.revision, summary: review.review!.summary, useOriginal: false,
      answers: ['morgan@example.org', 'Yes'], additional: '' };
    const edited = await (await call(path, edit)).json();
    expect(edited.review?.letterHtml).toBe(review.review?.letterHtml);
    expect((await call(path, approve(review))).status).toBe(409);
    const accepted = await call(path, approve(edited));
    expect(accepted.status).toBe(200);
    const interrupted = await claimApplicationStep();
    let checks = 0;
    await expect(exportPackage(interrupted!, interrupted!.work!, async () => {
      if (++checks === 3) throw new Error('Simulated shutdown');
    })).rejects.toThrow('Simulated shutdown');
    const exported = await GeneratedDocument.findOne({ jobId, status: 'exported' }).lean();
    expect(exported?.type).toBe('resume');
    await ApplicationRun.updateOne({ _id: run.id }, { leaseUntil: new Date(0) });
    // The real CLI must respect the injected local URI, recover the checkpoint, and reuse the saved bytes.
    await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/applicationWorker.ts', '--once'], {
      env: { ...process.env, MONGODB_URI: process.env.MONGODB_URI!, MONGODB_DB_NAME: process.env.MONGODB_DB_NAME! },
      windowsHide: true, timeout: 15_000,
    });
    const result = await getApplicationRun(owner, run.id);
    expect(result.status, result.message).toBe('ready');
    expect((await GeneratedDocument.findById(exported!._id))?.gridFsFileId).toEqual(exported?.gridFsFileId);
    const record = await Application.findOne({ ownerId: user, jobId });
    expect(record?.status).toBe('ready_for_review');
    expect(record?.resumeId?.toString()).toBe(result.files?.resume);
    expect(record?.coverLetterId?.toString()).toBe(result.files?.letter);
    expect(record?.answers).toContain('Yes');
    expect(await GeneratedDocument.countDocuments({ ownerId: user, status: 'exported' })).toBe(2);
    const route = 'jobs/' + jobId + '/';
    expect((await (await call('jobs/' + jobId)).json()).resumeContact).toMatchObject({ fullName: 'Morgan Chen', email: 'morgan@example.org' });
    const file = await call(route + 'files/' + result.files?.resume);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 2).toString()).toBe('PK');
    expect((await call(route + 'files/' + result.files?.resume, undefined, other)).status).toBe(404);
    expect((await (await call(route + 'unconfirmed', { attempted: true })).json()).status).toBe('unconfirmed');
    expect((await call(route + 'unconfirmed', { attempted: true })).status).toBe(409);
    expect((await startApplicationRun(owner, { jobId, resumeId })).status).toBe('ready');
    expect(await processApplicationStep()).toBe(false);
  }, 30_000);

  it('pauses, requests complete text and invalidates approval on a posting change', async () => {
    const jobId = await job('https://ca.indeed.com/viewjob?jk=test1', 'partial');
    const run = await startApplicationRun(owner, { jobId, resumeId });
    const path = 'runs/' + run.id;
    const paused = await (await call(path, { action: 'pause', revision: 0 })).json();
    expect(await processApplicationStep()).toBe(false);
    await call(path, { action: 'resume', revision: paused.revision });
    const incomplete = await drain(run.id);
    expect(incomplete.status).toBe('needs_input');
    await Job.updateOne({ _id: jobId }, { descriptionStatus: 'complete' });
    await call(path, { action: 'retry', revision: incomplete.revision });
    const review = await drain(run.id);
    expect(review.assisted).toBe(false);
    expect(review.status, review.message).toBe('review');
    const edited = await (await call(path, { action: 'edit', revision: review.revision, summary: 'Developer building Salesforce applications for internal users.',
      useOriginal: false, answers: ['morgan@example.org', 'Yes'], additional: '' })).json();
    expect(edited.step, edited.error).toBe('letter');
    const fresh = await drain(run.id);
    expect(fresh.review?.resumeHtml).toContain('internal users');
    await call(path, approve(fresh));
    await Job.updateOne({ _id: jobId }, { description: description + '\nNew requirement: C++.' });
    const changed = await drain(run.id);
    expect(changed.status, changed.message).toBe('review');
    expect(await GeneratedDocument.countDocuments({ ownerId: user, jobId })).toBe(0);
    expect((await call(path, { action: 'cancel', revision: changed.revision })).status).toBe(200);
    expect((await getApplicationRun(owner, run.id)).status).toBe('cancelled');
  });

  it('bounds retries and permits a deliberate resume-only review on letter failure', async () => {
    failLetters = true;
    const jobId = await job('https://ca.indeed.com/viewjob?jk=test2');
    const run = await startApplicationRun(owner, { jobId, resumeId });
    await drain(run.id);
    for (let i = 0; i < 2; i++) {
      await ApplicationRun.updateOne({ _id: run.id }, { dueAt: new Date(0) });
      await processApplicationStep();
    }
    const failed = await getApplicationRun(owner, run.id);
    expect(failed.status).toBe('failed');
    const review = await (await call('runs/' + run.id, { action: 'skipLetter', revision: failed.revision })).json();
    expect(review.status).toBe('review');
    expect(review.review.letterHtml).toBeUndefined();
    failLetters = false;
    await call('runs/' + run.id, { ...approve(review), format: 'pdf', includeLetter: false });
    const ready = await drain(run.id);
    expect(ready.status, ready.message).toBe('ready');
    expect(ready.files?.letter).toBeUndefined();
    const file = await call('jobs/' + jobId + '/files/' + ready.files?.resume);
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString()).toBe('%PDF');
    expect((await startApplicationRun(owner, { jobId, resumeId })).id).toBe(run.id);
    await Persona.collection.insertOne({ ownerId: user, fullName: 'Morgan Chen', resumeContent: content });
    const replacement = await startApplicationRun(owner, { jobId, resumeId: 'persona' });
    expect(replacement.id).not.toBe(run.id);
    failLetters = false;
    const updated = await drain(replacement.id);
    expect(updated.status, updated.message).toBe('review');
    expect(updated.review?.questions[1].answer).toBe('Yes');
    expect(updated.review?.additional).toBe('');
    expect((await Application.findOne({ jobId }))?.resumeId?.toString()).toBe(ready.files?.resume);
    await call('runs/' + replacement.id, approve(updated));
    expect((await drain(replacement.id)).status).toBe('ready');
  }, 30_000);

  it('reopens an older review, previews optional skill confirmations and rebuilds the letter on application', async () => {
    const jobId = await job('https://example.invalid/developer/flows');
    const posting = 'Salesforce Developer\nWhat you will do\nBuild Apex classes, triggers and Lightning Web Components. ' +
      'Design and build Flows and automation. Integrate Salesforce with other systems using REST and SOAP APIs. ' +
      'Write test classes and deploy using DevOps tools.\nWhat you bring\n3+ years of Salesforce development. Strong Apex, LWC, SOQL and Flow skills.\n' +
      'Nice to have\nSales Cloud, Service Cloud or Experience Cloud experience. Data Cloud or CPQ experience. Git, Copado or Gearset.';
    await Job.updateOne({ _id: jobId }, { description: posting });
    const original = new Types.ObjectId();
    const extractedText = 'Salesforce developer with Apex, SOQL, Lightning Web Components, CPQ, Salesforce APIs and Web Services.\nCloud & DevOps: GitHub, GitLab, AWS';
    const sourceHash = createHash('sha256').update('sections-v2\0').update(extractedText).digest('hex');
    const role = { company: 'Example', title: 'Salesforce Developer', startDate: '2021-08', endDate: '2023-12',
      current: false, description: 'Worked on CPQ using Apex, SOQL, Lightning Web Components, Salesforce APIs and Web Services.' };
    const degree = { degree: 'Bachelor of Engineering (B.E.)', fieldOfStudy: 'Information Technology',
      institution: 'Example College of Engineering', location: 'Ahmedabad, India', startDate: '2017-07', endDate: '2021-06', highlights: [] };
    const duplicate = { ...degree, degree: 'Bachelor', institution: degree.degree, location: degree.institution + ', Ahmedabad' };
    const certificate = { institution: 'Another College', degree: 'Postgraduate Certificate in Cloud Computing', highlights: [] };
    const education = [certificate, duplicate, degree];
    const parsed = CanonicalResumeSchema.parse({
      basics: { name: 'Morgan Chen', summary: 'Salesforce Developer specializing in SOQL, Apex and Lightning Web Components.' },
      skills: ['Apex', 'SOQL', 'Salesforce', 'Lightning Web Components', 'CPQ', 'GitHub'].map(name => ({ name })),
      experience: [role], education,
    });
    await OriginalDocument.collection.insertOne({ _id: original, ownerId: user, documentType: 'resume',
      gridFsFileId: new Types.ObjectId(), originalFilename: 'CRM.pdf', extractedText,
      textExtractionStatus: 'complete', parsedResume: { sourceHash, content: parsed } });
    const run = await startApplicationRun(owner, { jobId, resumeId: original.toString() });
    const path = 'runs/' + run.id;
    const confirmation = await drain(run.id);
    expect(confirmation.step).toBe('confirm');
    expect(confirmation.review?.letterHtml).toBeUndefined();
    expect(confirmation.review?.suggestedTerms?.sort()).toEqual(['DevOps', 'Flow', 'REST', 'SOAP API']);
    expect(confirmation.review?.resumeHtml).not.toContain('30%');
    expect(confirmation.coverage).toMatchObject({ covered: 4, total: 8, percent: 50, needed: 3 });
    expect((await call(path, { ...approve(confirmation), answers: [], includeLetter: false })).status).toBe(409);
    await call(path, { action: 'skipSuggestions', revision: confirmation.revision, answers: [], additional: '' });
    const review = await drain(run.id);
    expect(review.status, review.message).toBe('review');
    expect(review.review?.comparison?.skipped?.sort()).toEqual(['DevOps', 'Flow', 'REST', 'SOAP API']);
    expect(review.review?.suggestedTerms).toEqual([]);
    const oldLetter = (await ApplicationRun.findById(run.id))?.work?.letter?.id;
    await ApplicationRun.updateOne({ _id: run.id }, { $set: {
      'work.optimizer.baseline.education': education, 'work.best.education': education,
      'work.draft.education': education, 'work.resume.html': 'old duplicate preview',
    } });
    const reopened = await getApplicationRun(owner, run.id);
    expect(reopened.review?.resumeHtml.match(/Example College of Engineering/g)).toHaveLength(1);
    const terms = ['Flow', 'DevOps', 'REST', 'SOAP API'];
    expect(review.tailored?.score).toBeLessThan(80);
    expect(review.original?.keywords.find(k => k.keyword === 'DevOps')?.uploadOnly).toBe(true);
    const selection = { terms, target: 'experience:0', revision: review.revision };
    const previewPath = path + '/keywords';
    const pair = { ...selection, terms: ['Flow', 'REST'] };
    const bulletPreview = await (await call(previewPath, pair)).json();
    expect(bulletPreview.score).toBeGreaterThanOrEqual(80);
    expect(bulletPreview.coverage).toMatchObject({ percent: 75, covered: 6, total: 8, needed: 1 });
    const triple = await (await call(previewPath, { ...pair, terms: ['Flow', 'REST', 'SOAP API'] })).json();
    expect(triple.coverage).toMatchObject({ percent: 87.5, covered: 7, total: 8, needed: 0 });
    expect(bulletPreview.sentence).not.toContain('SOAP');
    const summaryPreview = await (await call(previewPath, { ...pair, target: 'summary' })).json();
    expect(summaryPreview.score).toBeLessThan(bulletPreview.score);
    expect((await call(previewPath, { ...selection, terms: ['Made up'] })).status).toBe(400);
    expect((await call(previewPath, { ...selection, target: 'experience:1' })).status).toBe(400);
    expect((await call(previewPath, selection, signAccessToken({ sub: new Types.ObjectId().toString(), email: 'other@example.org' }))).status).toBe(404);
    const preview = await (await call(previewPath, selection)).json();
    expect(preview.source, JSON.stringify(preview)).toBe('ollama');
    expect(preview.score).toBeGreaterThanOrEqual(80);
    expect((await getApplicationRun(owner, run.id)).tailored).toEqual(review.tailored);
    const details = { answers: [], additional: 'Please retain this answer.' };
    const action = { ...selection, ...details, action: 'addKeywords', sentence: preview.sentence };
    expect((await call(path, action)).status).toBe(400);
    expect((await call(path, { ...action, confirmed: true, sentence: 'Used only Flow.' })).status).toBe(400);
    const submit = { ...action, confirmed: true };
    expect((await call(path, submit)).status).toBe(200);
    expect((await call(path, submit)).status).toBe(409);
    const fresh = await drain(run.id);
    expect(fresh.status, fresh.message).toBe('review');
    expect(fresh.original).toEqual(review.original);
    expect(fresh.tailored?.score).toBe(preview.score);
    expect(fresh.coverage?.percent).toBe(100);
    expect(fresh.review?.additions?.[0]).toMatchObject({ revision: review.revision, confirmedAt: expect.any(String) });
    expect(fresh.review?.resumeHtml).toContain(preview.sentence);
    expect(fresh.review?.changes.some(change => change.proposed === preview.sentence)).toBe(true);
    expect(fresh.review?.additional).toBe(details.additional);
    expect((await ApplicationRun.findById(run.id))?.work?.letter?.id).not.toBe(oldLetter);
    expect(fresh.optimizerMessage).not.toContain('no improvement');
    expect((await call(path, { ...details, action: 'undoKeywords', revision: fresh.revision })).status).toBe(200);
    const undone = await drain(run.id);
    expect(undone.tailored).toEqual(review.tailored);
    expect(undone.coverage).toEqual(review.coverage);
    expect(undone.review?.resumeHtml).not.toContain(preview.sentence);
    const fallback = await (await call(previewPath, { revision: undone.revision, terms: ['Git'], target: 'summary' })).json();
    expect(fallback.source).toBe('template');
    expect(fallback.sentence).toContain('Git');
    expect((await call(path, { ...submit, revision: undone.revision })).status).toBe(200);
    const final = await drain(run.id);
    await call(path, { ...approve(final), ...details });
    const ready = await drain(run.id);
    expect(ready.status, ready.message).toBe('ready');
    const exported = await GeneratedDocument.findOne({ jobId, type: 'resume' }).lean();
    expect(exported?.canonicalContent).toMatchObject({ education: [certificate, degree], experience: [{ highlights: [preview.sentence] }] });
    expect((await OriginalDocument.findById(original).select('+parsedResume'))?.parsedResume?.content).toEqual(parsed);
  }, 30_000);

  it('checks an omitted skill once, accepts a subset of the remaining tools and keeps skipped claims out of export', async () => {
    const jobId = await job('https://example.invalid/developer/revision');
    await Job.updateOne({ _id: jobId }, { description: 'Required skills: Salesforce, Flow, REST, SOAP API and DevOps.' });
    const original = new Types.ObjectId();
    const extractedText = 'Salesforce developer.\nTechnical skills: Salesforce, Flow';
    const sourceHash = createHash('sha256').update('sections-v2\0').update(extractedText).digest('hex');
    await OriginalDocument.collection.insertOne({ _id: original, ownerId: user, documentType: 'resume',
      gridFsFileId: new Types.ObjectId(), originalFilename: 'Example.pdf', extractedText,
      textExtractionStatus: 'complete', parsedResume: { sourceHash, content } });
    const run = await startApplicationRun(owner, { jobId, resumeId: original.toString() });
    const path = 'runs/' + run.id;
    const confirm = await drain(run.id);
    expect(confirm.step).toBe('confirm');
    expect(confirm.review?.comparison?.passes).toHaveLength(2);
    expect(confirm.review?.suggestedTerms?.sort()).toEqual(['DevOps', 'REST', 'SOAP API']);
    expect(confirm.review?.resumeHtml).toContain('Flow');
    const accept = { action: 'addKeywords', terms: ['REST'], sentence: 'Used REST APIs for billing.', target: 'projects:0',
      confirmed: true, revision: confirm.revision, additional: '', answers: [] };
    expect((await call(path, accept)).status).toBe(200);
    expect((await call(path, accept)).status).toBe(409);
    suggestSkippedSkill = true;
    await processApplicationStep();
    const rejected = await ApplicationRun.findById(run.id).lean();
    expect(rejected?.retries).toBe(1);
    expect(rejected?.work?.letter).toBeUndefined();
    await ApplicationRun.updateOne({ _id: run.id }, { dueAt: new Date(0) });
    const review = await drain(run.id);
    expect(review.step).toBe('review');
    expect(review.review?.comparison?.skipped?.sort()).toEqual(['DevOps', 'SOAP API']);
    expect(review.review?.comparison?.passes).toHaveLength(2);
    expect(review.review?.resumeHtml).not.toMatch(/SOAP|30%|DevOps/);
    expect(review.review?.letterHtml).not.toMatch(/SOAP|30%|DevOps/);
    expect((await call(path, { ...approve(review), answers: [] })).status).toBe(200);
    expect((await drain(run.id)).status).toBe('ready');
    const exported = await GeneratedDocument.findOne({ jobId, type: 'resume' }).lean();
    expect(exported?.canonicalContent).toMatchObject({ projects: [{ highlights: [accept.sentence] }] });
    expect(JSON.stringify(exported?.canonicalContent)).not.toMatch(/SOAP|30%|DevOps/);
  });

  it.each(['writer', 'reviewer'] as const)('keeps the draft usable if the %s fails and can compare an older review', async agent => {
    const jobId = await job('https://example.invalid/developer/' + agent);
    const run = await startApplicationRun(owner, { jobId, resumeId });
    failedAgent = agent;
    const review = await drain(run.id);
    failedAgent = undefined;
    expect(review.step).toBe('review');
    expect(review.review?.comparison?.fallback).toBe(agent);
    expect(review.review?.resumeHtml).not.toContain('Created Salesforce applications.');
    await ApplicationRun.updateOne({ _id: run.id }, { $unset: { 'work.comparison': '', 'work.supportedTerms': '' } });
    const response = await call('runs/' + run.id, { action: 'compare', revision: review.revision,
      answers: ['morgan@example.org', 'Yes'], additional: 'Keep these answers.' });
    expect(response.status).toBe(200);
    const updated = await drain(run.id);
    expect(updated.review?.comparison?.passes).toHaveLength(1);
    expect(updated.review?.additional).toBe('Keep these answers.');
    expect(updated.review?.questions[1].answer).toBe('Yes');
    expect(updated.review?.resumeHtml).toBe(review.review?.resumeHtml);
  });

  it('prevents new work for closed jobs, outcomes and duplicate tracked destinations', async () => {
    const jobId = await job('https://ca.indeed.com/viewjob?jk=closed');
    await Job.updateOne({ _id: jobId }, { isClosed: true });
    await expect(startApplicationRun(owner, { jobId, resumeId })).rejects.toMatchObject({ statusCode: 409 });
    const applied = await job('https://example.invalid/position/12?utm_source=board');
    await Application.create({ ownerId: user, jobId: applied, title: 'Developer', source: 'manual',
      url: 'https://example.invalid/position/12?utm_source=board', status: 'applied', timeline: [] });
    await expect(startApplicationRun(owner, { jobId: applied, resumeId })).rejects.toMatchObject({ statusCode: 409 });
    const duplicate = await job('https://example.invalid/position/12?utm_source=other');
    await expect(startApplicationRun(owner, { jobId: duplicate, resumeId })).rejects.toMatchObject({ statusCode: 409 });
  });
});
