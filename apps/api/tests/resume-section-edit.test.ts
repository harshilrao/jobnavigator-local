import { summaryWarnings } from '@jobnavigator/shared';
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

it('suggests a new sentence from chosen keywords with no original text, notes or evidence', async () => {
  const selected = resumeSectionEditSchema.parse({ kind: 'bullet', selectedKeywords: ['Flow', 'REST'] });
  const text = 'Used Salesforce Flow and REST APIs.';
  draft.mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', selected)).toEqual({ text });
});

it('retries an existing field when the first model response declines to rewrite it', async () => {
  draft.mockResolvedValueOnce({ text: null }).mockResolvedValueOnce({ text: 'Created SQL reports for 20 users.' });

  expect(await suggestResumeSectionEdit('owner', input)).toEqual({ text: 'Created SQL reports for 20 users.' });
  expect(draft).toHaveBeenCalledTimes(2);
});

it('allows new posting terminology while preserving the original numbers', async () => {
  const text = 'Built SQL reports for 20 users with Docker.';
  draft.mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', input)).toEqual({ text });
  expect(draft).toHaveBeenCalledTimes(1);
});

it('retries changed numbers and still checks the next response', async () => {
  draft.mockResolvedValueOnce({ text: 'Built SQL reports using Docker for 40 users.' })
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
  expect(JSON.parse(draft.mock.calls[0][0][1].content).focus).toEqual(expect.arrayContaining(['CSS', 'HTML', 'JavaScript', 'Testing', 'PHP']));
  expect(draft).toHaveBeenCalledTimes(2);
});

it('can draft from the posting alone, including a term missing from the resume', async () => {
  const text = 'Web development focus includes PHP and MySQL applications.';
  draft.mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', {
    ...webSummary, evidence: '', original: '', keyword: 'PHP',
  })).toEqual({ text });
  expect(draft).toHaveBeenCalledTimes(1);
});

it('retries for a selected keyword even if the resume does not mention it', async () => {
  const text = 'Web developer focused on testing and maintaining PHP applications.';
  draft.mockResolvedValueOnce({ text: webAnswer }).mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', { ...webSummary, keyword: 'PHP' })).toEqual({ text });
});

it('does not return a keyword-free Salesforce summary when the retry also misses the job', async () => {
  draft.mockResolvedValue({ text: 'I developed Salesforce billing interfaces.' });
  const result = await suggestResumeSectionEdit('owner', webSummary);
  expect(result.text).toContain('Customized Shopify themes using HTML, CSS and JavaScript.');
  expect(result.text).not.toContain('Salesforce');
  expect(result).toMatchObject({ notice: expect.stringContaining('Review') });
});

it('keeps a relevant fourth sentence when shortening a draft instead of rejecting the whole summary', async () => {
  draft.mockResolvedValue({ text: 'I build websites. I enjoy debugging. I work with design teams. I use JavaScript to build forms.' });
  const result = await suggestResumeSectionEdit('owner', { ...webSummary, keyword: 'JavaScript' });
  expect(result.text).toContain('I use JavaScript to build forms.');
  expect(result.text?.split('. ').length).toBeLessThanOrEqual(3);
  expect(draft).toHaveBeenCalledTimes(1);
});

it('keeps an overlong single sentence editable after the retry and explains the actual issue', async () => {
  const text = 'I use JavaScript to build forms ' + 'and improve accessibility '.repeat(21) + 'for customers.';
  draft.mockResolvedValueOnce({ text }).mockResolvedValueOnce({ text: null });
  expect(await suggestResumeSectionEdit('owner', webSummary)).toMatchObject({
    text, notice: expect.stringContaining('65 words'),
  });
  expect(draft.mock.calls[1][0][0].content).toContain('shorten');
});

it('recognizes relevant job terms outside the first twelve prompt hints', async () => {
  const jdText = 'Angular AWS Azure CSS Docker Excel Git HTML Java Linux MySQL PHP Python React SQL TypeScript';
  const text = 'I use TypeScript to build web applications.';
  draft.mockResolvedValue({ text });
  expect(await suggestResumeSectionEdit('owner', { ...webSummary, jdText })).toEqual({ text });
  expect(draft).toHaveBeenCalledTimes(1);
});

it('explains a missed selected term while preserving an otherwise relevant draft', async () => {
  draft.mockResolvedValue({ text: webAnswer });
  expect(await suggestResumeSectionEdit('owner', { ...webSummary, keyword: 'PHP' })).toMatchObject({
    text: webAnswer, notice: expect.stringContaining('PHP'),
  });
});

it('identifies unchanged output separately from a missing keyword', async () => {
  draft.mockResolvedValue({ text: webSummary.original });
  expect(await suggestResumeSectionEdit('owner', webSummary)).toEqual({ error: expect.stringContaining('repeated') });
});

const webRequest = {
  ...webSummary, targetTitle: 'Web Developer', experienceMonths: 35,
  jdText: webSummary.jdText + '. Maintain and modify websites. Troubleshoot software issues. Write technical instructions.',
};
const professional = 'Web Developer with over two years of software development experience building and maintaining websites. Developed interactive user interfaces using JavaScript, HTML, and CSS across Salesforce and e-commerce platforms. Worked on troubleshooting application issues and testing software changes to keep customer checkout and billing workflows running reliably.';

it('retries the career objective from the Web Developer example and returns one relevant summary', async () => {
  draft.mockResolvedValueOnce({ text: 'A skilled Salesforce Developer with interests in enhancing front-end functionality. I am interested in learning JavaScript and exploring front-end development opportunities.' })
    .mockResolvedValueOnce({ text: professional });
  expect(await suggestResumeSectionEdit('owner', webRequest)).toEqual({ text: professional });
  expect(draft).toHaveBeenCalledTimes(2);
  const [system, data] = draft.mock.calls[1][0];
  expect(system.content).toContain('Replace career goals');
  expect(system.content).toContain('Lead with the target role');
  expect(JSON.parse(data.content)).toMatchObject({ targetTitle: 'Web Developer', experienceMonths: 35, duration: 'over 2 years',
    focus: expect.arrayContaining(['CSS', 'HTML', 'JavaScript', 'Testing', 'Troubleshooting']) });
});

it('retains the stronger editable suggestion if the model cannot improve keyword coverage', async () => {
  const text = 'Web Developer with two years of experience building websites. Maintained checkout pages using HTML and CSS. Designed reliable user interfaces for online shoppers.';
  draft.mockResolvedValueOnce({ text }).mockRejectedValueOnce(new Error('provider unavailable'));
  expect(await suggestResumeSectionEdit('owner', webRequest)).toMatchObject({ text, notice: expect.stringContaining('focus terms') });
});

it('does not require alphabetically first AJAX after two keyword misses', async () => {
  draft.mockResolvedValue({ text: 'Built enterprise billing interfaces.' });
  const result = await suggestResumeSectionEdit('owner', {
    ...webRequest, jdText: webRequest.jdText + ' Other languages include AJAX.',
  });
  expect(draft).toHaveBeenCalledTimes(2);
  expect(draft.mock.calls[1][0][0].content).toContain('HTML');
  expect(result).not.toHaveProperty('error');
  expect(result.text).toContain('Web Developer');
  expect(result.text).toContain('JavaScript');
  expect(result.text).not.toContain('AJAX');
});

it('keeps an explicitly selected AJAX term available without asking for evidence', async () => {
  draft.mockResolvedValue({ text: 'Built enterprise billing interfaces.' });
  const result = await suggestResumeSectionEdit('owner', { ...webRequest, keyword: 'AJAX', evidence: '', original: '' });
  expect(result.text).toContain('AJAX');
  expect(result).not.toHaveProperty('error');
});

it('uses new JD terminology in Auto Tailor without requiring a prior literal match', async () => {
  const text = 'Web Developer building storefronts with HTML, CSS and JavaScript. Customized Shopify themes for online stores and maintained the front end as client needs changed. Contributed to quality assurance by testing changes and debugging e-commerce pages before they were released to customers.';
  draft.mockResolvedValue({ text });
  const result = await suggestResumeSectionEdit('owner', { ...webSummary, targetTitle: 'Web Developer' }, true);
  const prompt = JSON.parse(draft.mock.calls[0][0][1].content);
  expect(prompt.jdText).toBe(webSummary.jdText);
  expect(prompt.focus).toContain('Quality assurance');
  expect(result.text).toBe(text);
});

it('allows a keyword alone to start an empty section', async () => {
  const text = 'Tested user interfaces as part of quality assurance.';
  draft.mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', { kind: 'bullet', original: '', facts: '', evidence: '', keyword: 'Quality assurance' })).toEqual({ text });
});

it('asks for every manually selected term when one is missing', async () => {
  draft.mockResolvedValueOnce({ text: 'Developed a site using CSS.' }).mockResolvedValueOnce({ text: webAnswer });
  const selectedKeywords = ['CSS', 'JavaScript', 'HTML'];
  const result = await suggestResumeSectionEdit('owner', { ...webSummary, selectedKeywords });
  expect(result.text).toBe(webAnswer);
  expect(JSON.parse(draft.mock.calls[0][0][1].content).focus.slice(0, 3)).toEqual(selectedKeywords);
  expect(draft).toHaveBeenCalledTimes(2);
});

it('retries a watched rewrite that has all selections but drops job terms and misstates tenure', async () => {
  const first = 'Web Developer with over two years of experience in HTML and CSS. I have a strong background in designing and maintaining checkout pages. I supported a growing team of developers by troubleshooting problems and testing changes on storefronts before deploying updates to production.';
  draft.mockResolvedValueOnce({ text: first }).mockResolvedValueOnce({ text: professional });
  const result = await suggestResumeSectionEdit('owner', { ...webRequest, original: 'Built interfaces using JavaScript.',
    watchSummary: true, selectedKeywords: ['HTML', 'CSS'] });
  expect(result.text).toBe(professional);
  const retry = draft.mock.calls[1][0][0].content;
  expect(retry).toContain('previous summary — JavaScript');
  expect(retry).toContain('Separate overall experience');
  expect(retry).toContain('personal pronouns');
});

const selections = ['MySQL', 'AJAX', 'Quality assurance', 'HTML', 'Customer service', 'Problem solving', 'Troubleshooting'];
const selectedRequest = {
  ...webRequest, keyword: selections[0], selectedKeywords: selections, watchSummary: true,
  original: 'Customized Shopify themes using HTML, CSS and JavaScript.',
  jdText: webRequest.jdText + ' AJAX, customer service and problem solving.',
};
const incomplete = 'I use MySQL, AJAX and HTML. My work includes quality assurance.';

it('repairs the seven-term selection after two incomplete responses without returning stale warnings', async () => {
  draft.mockResolvedValue({ text: incomplete });
  const result = await suggestResumeSectionEdit('owner', selectedRequest);
  expect(draft).toHaveBeenCalledTimes(2);
  expect(JSON.parse(draft.mock.calls[1][0][1].content)).toMatchObject({
    selectedKeywords: selections, focus: selections, missingKeywords: selections.slice(4),
  });
  expect(result.text).toContain(selectedRequest.original);
  expect(summaryWarnings(result.text!, selections, { selected: selections })).toEqual([]);
  expect(result).not.toHaveProperty('notice');
});

it('keeps one complete AI revision after a partial response', async () => {
  const text = 'Web Developer with over two years of overall professional experience supporting customer service teams. Built interactive forms using HTML, CSS, JavaScript, AJAX and MySQL to capture requests from online shoppers. Applied problem solving during troubleshooting and quality assurance checks to identify checkout issues before release.';
  draft.mockResolvedValueOnce({ text: incomplete }).mockResolvedValueOnce({ text });
  expect(await suggestResumeSectionEdit('owner', selectedRequest)).toEqual({ text });
});

it('handles eight arbitrary terms and an empty profile without inventing past projects', async () => {
  const selectedKeywords = Array.from({ length: 8 }, (_, index) => 'MapTool' + index);
  draft.mockResolvedValue({ text: null });
  const result = await suggestResumeSectionEdit('owner', {
    ...selectedRequest, selectedKeywords, keyword: selectedKeywords[0], experienceMonths: undefined,
    original: '', evidence: '', targetTitle: 'Surveyor', jdText: selectedKeywords.join(', '),
  });
  expect(result.text).toContain('Surveyor');
  expect(summaryWarnings(result.text!, selectedKeywords, { selected: selectedKeywords })).toEqual([]);
});
