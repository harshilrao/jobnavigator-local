import { expect, it } from 'vitest';
import { scanAutoResume } from '../src/resumeWatcher';

const draft = {
  basics: { name: 'Morgan', email: 'bad', summary: 'I built [insert metric] charts with GeoLoom.' },
  skills: [{ name: 'ArborFlow', category: 'Research' }],
  experience: [{ company: 'Company', title: 'Analyst', startDate: '2025-01', endDate: '2024-12', current: false,
    technologies: [], highlights: Array(8).fill('Responsible for reports.') }],
  projects: [{ name: '', technologies: [], highlights: ['Created a tool.'] }], education: [],
};

it('flags structural errors first and keeps live entry checks scoped', () => {
  const findings = scanAutoResume(draft, ['GeoLoom', 'ArborFlow']);
  expect(findings.slice(0, 4).every(item => item.level === 'error')).toBe(true);
  const messages = findings.map(item => item.message).join(' ');
  for (const phrase of ['email', 'before it starts', 'project name', 'unfinished', 'pronouns', 'GeoLoom', 'ArborFlow', 'repeats', 'seven bullets', 'action']) {
    expect(messages).toContain(phrase);
  }
  expect(scanAutoResume(draft, [], 'experience', 0)).toEqual(findings.filter(item => item.section === 'experience'));
  expect(scanAutoResume(draft, [], 'skills')).toEqual([]);
});

it('clears resolved errors and never treats every posting term as a required skill', () => {
  const edited = { ...draft, experience: [], projects: [], basics: { name: 'Morgan', phone: '555-555-0123',
    summary: 'Built charts using ArborFlow.' } };
  expect(scanAutoResume(edited, ['ArborFlow', 'GeoLoom'])).toEqual([
    expect.objectContaining({ level: 'review', message: expect.stringContaining('three sentences') }),
    expect.objectContaining({ level: 'review', message: expect.stringContaining('words') }),
  ]);
});

it('checks links and calendar dates without flagging partial or leap-year dates', () => {
  const resume = { ...draft, basics: { name: 'Morgan', website: 'broken link', linkedin: 'linkedin.com/in/morgan' },
    education: ['2023-02-29', '2024-02-29', '2024'].map(startDate => ({
      startDate, endDate: '2024', institution: 'North', degree: 'Diploma', highlights: [],
    })) };
  expect(scanAutoResume(resume, [], 'education')).toEqual([expect.objectContaining({ message: expect.stringContaining('Entry 1') })]);
  expect(scanAutoResume(resume, [], 'contact').map(item => item.message).join(' ')).toContain('website link');
  expect(scanAutoResume(resume, [], 'contact').map(item => item.message).join(' ')).not.toContain('linkedin link');
});

it('catches the multi-keyword rewrite without confusing JavaScript and Java or ignoring hyphens', () => {
  const original = 'Web Developer with over 2 years of overall experience focused on MySQL, Web development, and AJAX.';
  const summary = 'As a Web Developer, I have over 2 years of experience in technical documentation and Java. I designed and enhanced front-end functionality using HTML, CSS, JavaScript, and jQuery to improve website functionality and user experience. I have a strong background in problem-solving and quality assurance, which I applied to optimize Salesforce applications and ensure reliable performance.';
  const selected = ['Customer service', 'Problem solving', 'Quality assurance', 'Java'];
  const terms = [...selected, 'MySQL', 'Web development', 'AJAX', 'Technical documentation'];
  const results = scanAutoResume({ ...draft, basics: { name: 'Morgan', summary } }, terms, 'summary', undefined, { original, selected });
  const messages = results.map(item => item.message);
  expect(scanAutoResume({ ...draft, basics: { name: 'Morgan', summary: 'Built tools in JavaScript.' } }, terms, 'summary', undefined, { selected: ['Java'] })
    .some(item => item.message.includes('Missing selected terms — Java.'))).toBe(true);
  expect(messages.find(message => message.includes('Missing selected'))).toBe('Missing selected terms — Customer service. Include them where they fit the work.');
  for (const phrase of ['previous summary — MySQL, AJAX.', 'personal pronouns', 'generic praise', 'functionality', 'specifically on Java, Technical documentation']) {
    expect(messages.join(' ')).toContain(phrase);
  }
});

it('distinguishes a keyword list from tools applied to a task and separates overall tenure', () => {
  const terms = ['GeoLoom', 'ArborFlow', 'FluxMap'];
  const check = (summary: string) => scanAutoResume({ ...draft, basics: { name: 'Morgan', summary } }, terms, 'summary')
    .map(item => item.message).join(' ');
  expect(check('Analyst focused on GeoLoom, ArborFlow and FluxMap.')).toContain('keyword list');
  expect(check('Analyst with two years of overall experience. Built terrain maps with GeoLoom, ArborFlow and FluxMap. Shared results with planners.'))
    .not.toMatch(/keyword list|duration|three sentences/);
});
