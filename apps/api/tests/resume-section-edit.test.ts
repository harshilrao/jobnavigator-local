import { beforeEach, expect, it, vi } from 'vitest';
import { callLLMWithJson } from '../src/modules/ai/llm/llmClient';
import { resumeSectionEditSchema, suggestResumeSectionEdit } from '../src/modules/resumes/tailor/resumeSectionEdit';
import { suggestResumeSkillCategories } from '../src/modules/resumes/tailor/resumeSkillCategories';

vi.mock('../src/modules/ai/llm/llmClient', () => ({
  getLLMConfig: vi.fn(),
  callLLMWithJson: vi.fn(),
}));

const draft = vi.mocked(callLLMWithJson);
const input = resumeSectionEditSchema.parse({
  kind: 'bullet', original: 'Built SQL reports for 20 users.', facts: '',
  jdText: 'Build SQL reports using Docker.',
});

beforeEach(() => {
  draft.mockReset();
});

it('retries an existing field when the first model response declines to rewrite it', async () => {
  draft.mockResolvedValueOnce({ text: null }).mockResolvedValueOnce({ text: 'Created SQL reports for 20 users.' });

  expect(await suggestResumeSectionEdit('owner', input)).toEqual({ text: 'Created SQL reports for 20 users.' });
  expect(draft).toHaveBeenCalledTimes(2);
});

it('retries a rewrite that adds an undocumented tool and still checks the next response', async () => {
  draft.mockResolvedValueOnce({ text: 'Built SQL reports using Docker for 20 users.' })
    .mockResolvedValueOnce({ text: 'Created SQL reports for 30 users.' });

  expect(await suggestResumeSectionEdit('owner', input)).toEqual({ error: expect.stringContaining('failed a factual check') });
  expect(draft).toHaveBeenCalledTimes(2);
});

it('rejects a paraphrase of wording already in a sibling field', async () => {
  draft.mockResolvedValueOnce({ text: 'Created SQL reports for 20 users.' }).mockResolvedValueOnce({ text: 'Built SQL reports for 20 users.' });
  const duplicate = { ...input, existingWording: 'Developed SQL reports for 20 users.' };
  expect(await suggestResumeSectionEdit('owner', duplicate)).toEqual({ error: expect.stringContaining('repeats this entry') });
  expect(draft).toHaveBeenCalledTimes(2);
});

it('returns whole-entry wording without restating an accomplishment in the description', async () => {
  const original = '- Built SQL reports for 20 users.\n- Reviewed monthly invoices.';
  draft.mockResolvedValueOnce({ text: 'Created SQL reports for 20 users.\n- Built SQL reports for 20 users.\n- Reviewed monthly invoices.' });
  expect(await suggestResumeSectionEdit('owner', { ...input, kind: 'section', original })).toEqual({ text: original });
});

const groups = { 'Programming Languages': ['C++'], Infrastructure: ['Kubernetes fundamentals'], 'Version control': ['Git'] };
const skillNames = ['C++', 'Kubernetes fundamentals', 'Git', 'Git'];

it('accepts a complete category suggestion with every original skill intact', async () => {
  draft.mockImplementationOnce(async (_messages, _config, options) => options?.schema?.parse({ groups }));
  expect(await suggestResumeSkillCategories('owner', skillNames)).toEqual([
    { name: 'C++', category: 'Programming Languages' },
    { name: 'Kubernetes fundamentals', category: 'Infrastructure' },
    { name: 'Git', category: 'Version control' },
  ]);
});

it.each([
  { ...groups, Tools: ['Docker'] },
  { ...groups, Infrastructure: ['Kubernetes'] },
  { ...groups, Infrastructure: ['Kubernetes fundamentals', 'Git'] },
  { ...groups, 'Version control': [] },
])('rejects category suggestions that add, rename, duplicate, or omit a skill', async invalidGroups => {
  draft.mockImplementationOnce(async (_messages, _config, options) => options?.schema?.parse({ groups: invalidGroups }));
  await expect(suggestResumeSkillCategories('owner', skillNames)).rejects.toThrow();
});

const webSummary = resumeSectionEditSchema.parse({
  kind: 'summary',
  original: 'I worked on Salesforce billing for 18 months and maintained Apex code.',
  evidence: 'Customized Shopify themes using HTML, CSS and JavaScript.\nParticipated in testing and debugging e-commerce sites.',
  facts: '',
  jdText: 'Web Developer. Required Skills/Experience Quality Assurance Testing and Validation Experience. Development experience (any language ie Javascript, Java, PHP, CSS, HTML) Microsoft SQL Server and MySQL Nice to have: Linux and Unix Experience',
});
const webAnswer = 'I customized Shopify themes using HTML, CSS and JavaScript. I also helped with testing and debugging e-commerce sites.';

it('retries an unrelated summary and accepts a web-focused rewrite without old Salesforce metrics', async () => {
  draft.mockResolvedValueOnce({ text: webSummary.original }).mockResolvedValueOnce({ text: webAnswer });
  expect(await suggestResumeSectionEdit('owner', webSummary)).toEqual({ text: webAnswer });
  expect(JSON.parse(draft.mock.calls[0][0][1].content).focus.sort()).toEqual(['CSS', 'HTML', 'JavaScript', 'Testing']);
  expect(draft).toHaveBeenCalledTimes(2);
});

it.each(['I wrote Java and PHP.', 'I used MySQL.', 'I performed quality assurance.', 'I managed 12 stores.',
  'I wrote SQL queries.', 'I used Linux.', 'I handled customer service.', 'I administered Oracle.'])(
  'blocks an unsupported addition to the summary: %s', async extra => {
    draft.mockResolvedValue({ text: webAnswer + ' ' + extra });
    expect(await suggestResumeSectionEdit('owner', webSummary)).toHaveProperty('error');
    expect(draft).toHaveBeenCalledTimes(2);
  },
);

it('does not return a keyword-free Salesforce summary when the retry also misses the job', async () => {
  draft.mockResolvedValue({ text: 'I developed Salesforce billing interfaces.' });
  expect(await suggestResumeSectionEdit('owner', webSummary)).toHaveProperty('error');
});
