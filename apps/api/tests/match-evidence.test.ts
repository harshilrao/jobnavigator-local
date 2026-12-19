import { afterEach, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { CanonicalResumeSchema } from '@jobnavigator/shared';
import { buildScoringMessages, OllamaProvider, PROMPT_VERSION, textChecksum, type AIProvider } from '../src/modules/ai/ai.provider';
import { reviewMatch } from '../src/modules/ai/matchReport';
import { MatchReport } from '../src/modules/ai/ai.model';
import { getJobMatches, scoreJob } from '../src/modules/ai/ai.service';
import { OriginalDocument } from '../src/modules/documents/document.model';
import { Job } from '../src/modules/jobs/job.model';
import { getJobMatch } from '../src/modules/jobs/job.service';
import { rankJobPage } from '../src/modules/jobs/jobRanking';
import { extractDerivedFields } from '../src/modules/jobs/job-description';
import { postingMatch } from '../src/modules/resumes/baseMatch';
import * as llm from '../src/modules/ai/llm/llmClient';
import * as settings from '../src/modules/settings/settings.service';
import * as templates from '../src/modules/resumes/resume.service';
import { DEFAULT_RESUME_TEMPLATE, GeneratedDocument, Resume, ResumeTemplate } from '../src/modules/resumes/resume.model';
import { tailorUploadedResume } from '../src/modules/resumes/tailor';
import * as tracer from '../src/modules/resumes/tracerLinks';

const description = [
  'Build Lightning Web Components and integrate REST and SOAP APIs.',
  'Deploy using DevOps tools.',
  'What you bring',
  '3+ years building Salesforce applications',
  'Strong Apex, LWC, SOQL and Flow skills',
  'Nice to have',
  'Sales Cloud, Service Cloud or Experience Cloud',
  'Data Cloud or CPQ',
  'Git, Copado or Gearset',
  'What we offer',
  'Support for certifications',
  'Pay: $100.00-$50,000.00 per year',
].join('\n');
const originalText = 'Salesforce developer. Built customer tools with Apex, LWC and SOQL.\nAdditional skills: DevOps, CPQ.\nNo experience with Git.';
const base = {
  originalText,
  resume: CanonicalResumeSchema.parse({
    basics: { name: 'Alex', summary: 'Salesforce developer.' },
    skills: [{ name: 'Apex' }, { name: 'Git' }, { name: 'Flow' }],
    experience: [{ title: 'Salesforce developer', company: 'Example', current: true, startDate: '2021', description: '',
      highlights: ['Built customer tools with Apex, LWC and SOQL.'] }],
  }),
};
const posting = { description, derivedSkills: ['rest'], isClosed: false, descriptionStatus: 'complete' };

afterEach(() => { vi.restoreAllMocks(); });

it('uses the shared tailoring flow for older clients and builds its quick report locally', async () => {
  const ownerId = new Types.ObjectId().toString();
  const originalResumeId = new Types.ObjectId();
  const jobId = new Types.ObjectId();
  const sourceHash = createHash('sha256').update('sections-v2\0').update(originalText).digest('hex');
  vi.spyOn(OriginalDocument.collection, 'findOne').mockResolvedValue({
    _id: originalResumeId, originalFilename: 'example.pdf', extractedText: originalText,
    extractionVersion: 3, textExtractionStatus: 'complete', parsedResume: { sourceHash, content: base.resume },
  });
  vi.spyOn(Job.collection, 'findOne').mockResolvedValue({ ...posting, _id: jobId, title: 'Developer' });
  vi.spyOn(settings, 'getSetting').mockResolvedValue('light');
  vi.spyOn(templates, 'getDefaultResumeTemplate').mockResolvedValue(new ResumeTemplate(DEFAULT_RESUME_TEMPLATE));
  vi.spyOn(llm, 'getLLMConfig').mockResolvedValue({ primary: { provider: 'ollama', model: 'test' } });
  const rewrite = vi.spyOn(llm, 'callLLMWithJson').mockResolvedValue({ experience: [] });
  const chat = vi.spyOn(OllamaProvider.prototype, 'structuredChat').mockRejectedValue(new Error('offline'));
  const insertedId = new Types.ObjectId();
  vi.spyOn(Resume.collection, 'insertOne').mockResolvedValue({ acknowledged: true, insertedId });
  vi.spyOn(GeneratedDocument.collection, 'insertOne').mockResolvedValue({ acknowledged: true, insertedId });
  vi.spyOn(tracer, 'addTracerLinksToDocument').mockResolvedValue({});
  const result = await tailorUploadedResume(ownerId, {
    originalResumeId: originalResumeId.toString(), jobId: jobId.toString(),
  });
  expect(rewrite).toHaveBeenCalledTimes(1);
  expect(chat).not.toHaveBeenCalled();
  expect(result.stages?.keywordCoverage).toBeDefined();
  expect(result.autoScore?.matchScore).toBe(postingMatch({ resume: CanonicalResumeSchema.parse(result.canonicalResume) }, posting)?.score);
  expect(result.tracerLinks).toEqual({});
});

it('uses the same score for filtering, keyword details and the persisted review', async () => {
  const ownerId = new Types.ObjectId();
  const jobId = new Types.ObjectId();
  const resumeId = new Types.ObjectId();
  const doc = { ...posting, ownerId, _id: jobId, updatedAt: new Date() };
  const sourceHash = createHash('sha256').update('sections-v2\0').update(originalText).digest('hex');
  vi.spyOn(OriginalDocument.collection, 'findOne').mockResolvedValue({
    _id: resumeId, ownerId, extractedText: originalText, extractionVersion: 3, textExtractionStatus: 'complete',
    parsedResume: { sourceHash, content: base.resume },
  });
  vi.spyOn(Job.collection, 'findOne').mockResolvedValue(doc);
  vi.spyOn(Job.collection, 'find').mockReturnValue({
    toArray: async () => [doc],
  } as unknown as ReturnType<typeof Job.collection.find>);
  vi.spyOn(MatchReport.collection, 'findOne').mockResolvedValue(null);
  vi.spyOn(MatchReport.collection, 'findOneAndUpdate').mockResolvedValue({
    _id: new Types.ObjectId(), ownerId, jobId, resumeId, provider: 'ollama', modelName: 'test',
    status: 'pending', promptVersion: PROMPT_VERSION, jdChecksum: textChecksum(description), resumeChecksum: textChecksum(originalText),
  });
  const save = vi.spyOn(MatchReport.collection, 'updateOne').mockResolvedValue({
    acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null,
  });
  const chat = vi.spyOn(OllamaProvider.prototype, 'structuredChat').mockResolvedValue({ evidence: [], matchScore: 40 });
  const args = [ownerId.toString(), jobId.toString(), resumeId.toString()] as const;
  const page = await rankJobPage(args[0], { ownerId }, { page: 1, limit: 10, sort: 'createdAt', order: 'desc' }, base, false);
  const detail = await getJobMatch(...args);
  expect(chat).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(detail?.quality?.score).toBe(66);
  expect(detail?.evidence?.matchScore).toBe(detail?.match?.score);
  expect(detail?.evidence?.requiredSkills).toContainEqual(expect.objectContaining({
    skill: 'Apex', jdEvidence: 'Strong Apex, LWC, SOQL and Flow skills',
    resumeEvidence: 'Built customer tools with Apex, LWC and SOQL.',
  }));
  expect(detail?.evidence?.requiredSkills).toContainEqual(expect.objectContaining({
    skill: 'Git or Copado or Gearset', resumeEvidence: 'missing',
  }));
  const report = await scoreJob(...args);
  expect(chat).toHaveBeenCalledTimes(1);
  const score = page.page[0].score;
  expect(score).toBeTypeOf('number');
  expect(score).not.toBe(40);
  expect(detail?.match?.score).toBe(score);
  expect(report.matchScore).toBe(score);
  expect(save.mock.calls[0][1]).toMatchObject({ $set: { matchScore: score, matchReport: { matchScore: score } } });
});

it('gives legacy flat postings and new imports identical priority, choices, evidence and points', () => {
  const flat = description.replaceAll('\n', ' ');
  const match = postingMatch(base, posting)!;
  expect(postingMatch(base, { ...posting, description: flat })).toEqual(match);
  expect(match.keywords).toEqual(expect.arrayContaining([
    expect.objectContaining({ keyword: 'Lightning Web Components', category: 'required', applied: true }),
    expect.objectContaining({ keyword: 'DevOps', category: 'core', matched: 'DevOps', uploadOnly: true, applied: false }),
    expect.objectContaining({ keyword: 'Flow', matched: undefined }),
    expect.objectContaining({ keyword: 'Git or Copado or Gearset', category: 'preferred', matched: undefined }),
    expect.objectContaining({ keyword: 'Data Cloud or CPQ', category: 'preferred', matched: 'CPQ' }),
  ]));
  expect(match.keywords.filter(k => k.category === 'preferred')).toHaveLength(3);
  expect(match.score).toBe(Math.floor(100 * match.earned / match.total));
  expect(match.parts.find(p => p.label === 'Experience and projects')?.gaps).toContain('DevOps');
  expect(match.parts.find(p => p.label === 'Core skills and duties')?.gaps).not.toContain('DevOps');
  expect(postingMatch(base, { ...posting, descriptionStatus: 'partial' })?.score).toBeNull();
  expect(extractDerivedFields(flat).derivedRequirements.join(' ')).not.toMatch(/pay|gearset|time, for client/i);
});

it('rejects invented job terms, conflicting scores and quotes while keeping the same ranking score', async () => {
  const match = postingMatch(base, posting)!;
  const provider = { structuredChat: vi.fn().mockResolvedValue({
    evidence: [
      { skill: 'Apex', jdEvidence: 'Strong Apex', resumeEvidence: 'Built customer tools with Apex' },
      { skill: 'Git', jdEvidence: 'Git', resumeEvidence: 'Expert in Git' },
      { skill: 'AWS', jdEvidence: 'AWS', resumeEvidence: 'AWS' },
      { skill: 'Flow', jdEvidence: 'Flow and document governance', resumeEvidence: 'Built Flow automation' },
    ],
    matchScore: 40, relevantKeywords: ['AWS', 'MongoDB'], fitSummary: 'Document governance required.',
  }) } as unknown as AIProvider;
  const result = await reviewMatch(provider, match, originalText, description);
  expect(result.matchScore).toBe(match.score);
  expect(result.relevantKeywords).toContain('CPQ');
  expect(result.requiredSkills).toContainEqual(expect.objectContaining({
    skill: 'Apex', requirement: 'required', jdEvidence: 'Strong Apex', resumeEvidence: 'Built customer tools with Apex',
  }));
  expect(result.requiredSkills).toContainEqual(expect.objectContaining({
    skill: 'Git or Copado or Gearset', requirement: 'preferred', status: 'missing',
  }));
  expect(JSON.stringify(result)).not.toMatch(/AWS|MongoDB|governance|Expert in Git|Built Flow automation/i);
  expect(buildScoringMessages('test', 'test')[0].content).not.toMatch(/salesforce|governance|aws|mongodb/i);
});

it('only returns reports for current owner, scorer, description and upload content', async () => {
  const ownerId = new Types.ObjectId();
  const jobId = new Types.ObjectId();
  const resumeId = new Types.ObjectId();
  const report = { ownerId, jobId, resumeId, promptVersion: PROMPT_VERSION, status: 'complete',
    jdChecksum: textChecksum(description), resumeChecksum: textChecksum(originalText) };
  vi.spyOn(Job.collection, 'findOne').mockResolvedValue({ description });
  const findReports = vi.spyOn(MatchReport.collection, 'find').mockReturnValue({
    toArray: async () => [{ ...report, _id: new Types.ObjectId() },
      { ...report, _id: new Types.ObjectId(), resumeChecksum: 'outdated' }],
  } as unknown as ReturnType<typeof MatchReport.collection.find>);
  vi.spyOn(OriginalDocument.collection, 'find').mockReturnValue({
    toArray: async () => [{ _id: resumeId, extractedText: originalText }],
  } as unknown as ReturnType<typeof OriginalDocument.collection.find>);
  const results = await getJobMatches(ownerId.toString(), jobId.toString());
  expect(results).toHaveLength(1);
  expect(findReports.mock.calls[0][0]).toMatchObject({
    ownerId, jobId, status: 'complete', promptVersion: PROMPT_VERSION, jdChecksum: textChecksum(description),
  });
});
