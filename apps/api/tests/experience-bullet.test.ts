import { beforeEach, expect, it, vi } from 'vitest';
import { callLLM } from '../src/modules/ai/llm/llmClient';
import { resumeSectionEditSchema, suggestResumeSectionEdit } from '../src/modules/resumes/tailor/resumeSectionEdit';

vi.mock('../src/modules/ai/llm/llmClient', () => ({ getLLMConfig: vi.fn(), callLLM: vi.fn() }));
const model = vi.mocked(callLLM);
const reply = (content: string) => model.mockResolvedValueOnce({ content, provider: 'ollama', model: 'test' });
const generate = (fields = {}) => suggestResumeSectionEdit('owner', resumeSectionEditSchema.parse({
  kind: 'bullet', experienceAction: 'generate', original: '', facts: '', jobTerms: ['SQL'], ...fields,
}));

beforeEach(() => { model.mockReset(); });

it('uses a missing keyword without evidence and returns only the first bullet', async () => {
  reply('• Built SQL reports for the billing team.\n• Improved database maintenance.');
  expect(await generate()).toEqual({ text: 'Built SQL reports for the billing team.' });
  expect(JSON.parse(model.mock.calls[0][0][1].content).keyword).toBe('SQL');
  expect(model).toHaveBeenCalledTimes(1);
});

it('prioritizes rough notes and accepts alternate JSON from local models', async () => {
  reply('```json\n{"text":["Fixed checkout errors on mobile devices."]}\n```');
  expect(await generate({ original: 'fix mobile checkout errors' })).toEqual({ text: 'Fixed checkout errors on mobile devices.' });
  expect(JSON.parse(model.mock.calls[0][0][1].content)).toEqual({ notes: 'fix mobile checkout errors' });
});

it('humanizes the chosen text without injecting a different job term', async () => {
  reply('Fixed checkout errors on mobile devices.');
  const original = 'Resolved issues pertaining to mobile checkout.';
  await generate({ experienceAction: 'humanize', original, jdText: 'Work with SQL' });
  expect(JSON.parse(model.mock.calls[0][0][1].content)).toEqual({ notes: original });
});

it('retries malformed replies and missed keywords once', async () => {
  reply('{"text":[]}');
  reply('Built SQL reports for billing.');
  expect(await generate()).toEqual({ text: 'Built SQL reports for billing.' });
  reply('Built internal dashboards.');
  reply('Built internal dashboards using SQL.');
  expect(await generate()).toEqual({ text: 'Built internal dashboards using SQL.' });
  expect(model).toHaveBeenCalledTimes(4);
});

it('keeps invalid output out of the editor when both attempts fail', async () => {
  reply('{"text":');
  reply('null');
  expect(await generate()).toEqual({ error: expect.stringContaining('unchanged') });
  expect(model).toHaveBeenCalledTimes(2);
});

it.each([
  ['education', 'coursework'],
  ['projects', 'project feature'],
  ['skills', 'example sentence'],
])('generates one %s sentence directly from a keyword', async (writingSection, instruction) => {
  reply('Used SQL to analyze reporting data.');
  expect(await generate({ writingSection, keyword: 'SQL' })).toEqual({ text: 'Used SQL to analyze reporting data.' });
  expect(model.mock.calls[0][0][0].content).toContain(instruction);
  expect(model).toHaveBeenCalledTimes(1);
});

it('retries a partial keyword match and returns a single sentence with every selected term', async () => {
  reply('Styled checkout pages using CSS.');
  reply('Built checkout pages with HTML, CSS and JavaScript.');
  expect(await generate({ selectedKeywords: ['CSS', 'HTML', 'JavaScript'] })).toEqual({
    text: 'Built checkout pages with HTML, CSS and JavaScript.',
  });
  expect(model).toHaveBeenCalledTimes(2);
});
