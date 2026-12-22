import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanonicalResumeSchema, type ReferenceResume } from '@jobnavigator/shared';
import * as llm from '../src/modules/ai/llm/llmClient';
import { prepareRun } from '../src/modules/resumes/autopilot/optimizer';
import { baseMatch } from '../src/modules/resumes/baseMatch';
import { compareReference, writeReference } from '../src/modules/applications/run.comparison';
import { baseSupport, keywordCoverage, omittedSkills } from '../src/modules/applications/run.coverage';
import { suggestKeywords, withKeywords, undoKeywords } from '../src/modules/applications/run.keywords';
import type { RunWork } from '../src/modules/applications/run.model';

vi.mock('../src/modules/resumes/autopilot/service', () => ({
  ollamaConfig: async () => ({ primary: { provider: 'ollama', model: 'qwen2.5:3b', baseUrl: 'http://127.0.0.1:11434' } }),
}));
afterEach(() => vi.restoreAllMocks());
const signal = new AbortController().signal;
const source = 'Built LWC for internal users.';
const posting = 'Required skills: Apex, Lightning Web Components, Salesforce, SOQL and Flow.\nNice to have: Git or Gearset.';
function setup(description = posting) {
  const baseline = CanonicalResumeSchema.parse({
    basics: { name: 'Private Applicant', email: 'somebody@example.com', summary: 'Salesforce developer.' },
    skills: [{ name: 'Git' }, { name: 'Gearset' }],
    experience: [
      { company: 'Private one', title: 'Front Developer', description: source, startDate: '2020-01', endDate: '2021-01' },
      { company: 'Private two', title: 'Front Developer', description: 'Used Apex and SOQL.', startDate: '2021-01', current: true },
    ],
  });
  const { run: optimizer, draft } = prepareRun('test', baseline, description, []);
  const work: RunWork = { optimizer, draft, best: draft, useOriginal: false, original: baseMatch(baseline, description, []),
    sourceId: 'test', sourceName: 'private.pdf', inputHash: 'test', scoreVersion: 3, questions: [], additional: '' };
  work.supportedTerms = baseSupport(work);
  return work;
}
const reference: ReferenceResume = {
  summary: 'Salesforce developer.', skills: ['Flow'],
  sections: [
    { id: 'experience:0', title: 'Front Developer', bullets: ['Built Lightning Web Components for internal users.'] },
    { id: 'experience:1', title: 'Front Developer', bullets: ['Led a Flow rollout and cut costs by 30%.'] },
  ],
};
const rewrite = { decision: 'rewrite', sourceId: 'experience:0:description',
  quote: source, rewrite: 'Built Lightning Web Components for internal users.' };
function respond(answer: unknown) {
  return vi.spyOn(llm, 'callLLMWithJson').mockImplementationOnce(async (_messages, _config, options) => options!.schema!.parse(answer));
}

describe('isolated reference resume comparison', () => {
  it.runIf(process.env.TEST_LOCAL_COMPARISON === '1')('compares a synthetic Salesforce application using local Ollama', async () => {
    const work = setup('Salesforce developer. Build Lightning Web Components. Integrate Salesforce using REST and SOAP APIs. ' +
      'Deploy using DevOps tools. Required skills: Apex, SOQL and Flow.');
    const example = await writeReference('test', work, signal);
    expect(example.sections.map(section => section.title)).toEqual(['Front Developer', 'Front Developer']);
    const result = await compareReference('test', work, example, undefined, signal);
    expect(result.findings.some(f => f.decision === 'confirm')).toBe(true);
    expect(result.draft.experience.map(role => role.company)).toEqual(['Private one', 'Private two']);
    expect(keywordCoverage(work, result.draft).covered).toBe(keywordCoverage(work).covered);
  }, 360_000);

  it('sends only the posting, grouped requirements and role slots, restoring exact titles and ordering on return', async () => {
    const work = setup();
    const request = respond({ ...reference, sections: Object.fromEntries([...reference.sections].reverse().map(s => [s.id, s.bullets])) });
    const result = await writeReference('user', work, signal);
    expect(result).toEqual(reference);
    const messages = request.mock.calls[0][0];
    expect(messages).toHaveLength(2);
    const input = JSON.parse(messages[1].content);
    expect(Object.keys(input).sort()).toEqual(['posting', 'requirements', 'roles']);
    expect(input.roles).toEqual(reference.sections.map(({ id, title }) => ({ id, title })));
    expect(request.mock.calls[0][2]?.ollamaFormat).toMatchObject({
      properties: { sections: { required: ['experience:0', 'experience:1'], additionalProperties: false } },
    });
    expect(messages[1].content).not.toMatch(/Private|somebody|2021|internal users|\.pdf|matched/i);
  });
  it('rejects ambiguous slots even if two employers used the same title', async () => {
    respond({ ...reference, sections: { 'experience:0': ['First role'], 'unknown:1': ['Another role'] } });
    await expect(writeReference('user', setup(), signal)).rejects.toThrow('roles');
  });
  it('expands documented terms without moving work or counting the reference as support', async () => {
    const work = setup();
    const before = structuredClone(work.draft);
    respond({ decisions: { c2: rewrite, c3: { ...rewrite, rewrite: 'Led a Flow rollout and cut costs by 30%.' } } });
    const result = await compareReference('user', work, reference, undefined, signal);
    expect(result.draft.experience[0].description).toBe(rewrite.rewrite);
    expect(result.draft.experience[1]).toEqual(before.experience[1]);
    expect(result.findings).toContainEqual(expect.objectContaining({ decision: 'rewrite', quote: source, applied: rewrite.rewrite }));
    expect(result.findings).toContainEqual(expect.objectContaining({ decision: 'confirm', terms: ['Flow'] }));
    expect(work.draft).toEqual(before);
    expect(work.optimizer.baseline.experience[0].description).toBe(source);
    expect(keywordCoverage(work, result.draft)).toMatchObject({ covered: 4, total: 5, needed: 0, requiredMissing: ['Flow'],
      preferred: { covered: 1, total: 1 } });
    expect(JSON.stringify(result.draft)).not.toMatch(/30%|Flow/);
  });
  it.each([
    { quote: 'Built LWC' }, { rewrite: 'Led a team that built LWC for internal users.' },
    { rewrite: 'Built LWC for 200 internal users.' }, { rewrite: 'Built LWC.' },
    { claimId: 'c3' }, { sourceId: 'experience:1:description', quote: 'Used Apex and SOQL.', rewrite: 'Developed Apex and SOQL.' },
  ])('rejects ungrounded changes %o', async change => {
    const work = setup();
    respond({ decisions: { ['claimId' in change ? change.claimId! : 'c2']: { ...rewrite, ...change } } });
    expect((await compareReference('user', work, reference, undefined, signal)).draft).toEqual(work.draft);
  });
  it('permits a focused recovery of literal upload skills without treating category headings as skills', async () => {
    const work = setup('Required skills: Flow, DevOps, Apex.');
    const raw = 'Technical skills: Flow, Apex' + '\nCloud & DevOps: GitHub';
    expect(omittedSkills(work, raw)).toEqual(['Flow']);
    work.focus = ['Flow'];
    respond({ decisions: { c1: { decision: 'skill', sourceId: 'upload:0', quote: 'Flow' } } });
    const result = await compareReference('user', work, reference, raw, signal);
    expect(result.draft.skills.map(s => s.name)).toContain('Flow');
    expect(result.draft.skills.map(s => s.name)).not.toContain('DevOps');
    expect(result.draft.experience).toEqual(work.draft.experience);
  });
  it('adds only selected terms at the confirmed role and reverses the coverage on undo', () => {
    const work = setup('Required skills: Flow, REST and SOAP API.');
    const before = keywordCoverage(work);
    const addition = { target: 'experience:1', terms: ['Flow', 'REST'], sentence: 'Used Flow and REST.' };
    expect(() => withKeywords(work, { ...addition, sentence: 'Used Flow and REST with SOAP APIs.' })).toThrow('SOAP');
    const { draft, change } = withKeywords(work, addition);
    work.draft = draft;
    work.additions = [change];
    expect(keywordCoverage(work).covered).toBe(2);
    expect(work.draft.experience[1].highlights).toEqual([addition.sentence]);
    expect(work.draft.experience[0].highlights).toEqual([]);
    expect(() => withKeywords(work, addition)).toThrow('already added');
    undoKeywords(work);
    expect(keywordCoverage(work)).toEqual(before);
  });
  it('leaves unscorable postings unscored', () => {
    expect(keywordCoverage(setup('Join our team.'))).toMatchObject({ percent: null, covered: 0, total: 0 });
  });
  it('previews an exact reference bullet only at its own role and requires a separate confirmation to apply it', async () => {
    const work = setup('Required skills: Flow, REST and SOAP API.');
    const claim = 'Used Flow and REST for billing.';
    const example = { ...reference, sections: [{ ...reference.sections[0], bullets: [claim] }] };
    respond({ decisions: { c2: { decision: 'confirm' } } });
    const { findings } = await compareReference('user', work, example, undefined, signal);
    work.comparison = { passes: [{ reference: example, findings }] };
    const selection = { revision: 1, target: 'experience:0', terms: ['Flow', 'REST'] };
    const preview = await suggestKeywords('user', work, selection);
    expect(preview).toMatchObject({ sentence: claim, source: 'reference', coverage: { covered: 2 } });
    expect(work.draft.experience[0].highlights).toEqual([]);
    respond({ sentence: 'Led a Flow rollout with REST and SOAP APIs.' });
    const other = await suggestKeywords('user', work, { ...selection, target: 'experience:1' });
    expect(other.source).toBe('template');
    expect(other.sentence).not.toMatch(/billing|SOAP|Led/);
  });
});
