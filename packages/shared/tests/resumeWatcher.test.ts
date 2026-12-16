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
