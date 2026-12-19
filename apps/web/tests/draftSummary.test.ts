import { expect, it } from 'vitest';
import { experienceMonths, draftSummaryContext, syncContactSummary } from '@/components/draftSummary';
import { editTargets } from '@/components/editTargets';
import type { CanonicalResume } from '@/lib/api';

it('updates matching draft details together without cascading replacements or modifying the source', () => {
  const before = {
    name: 'Alex Li', headline: 'C++ Developer', location: 'Toronto, ON', phone: '+1 (555) 012-3456',
    summary: 'Alex Li, a C++ developer based in Toronto, ON. Built reporting tools. Call +1 (555) 012-3456.',
  };
  expect(syncContactSummary(before, { ...before, name: 'Alex Lin', headline: 'Senior C++ Developer',
    location: 'Hamilton, ON', phone: '555-1234' }))
    .toBe('Alex Lin, a Senior C++ Developer based in Hamilton, ON. Built reporting tools. Call 555-1234.');
  expect(before.summary).toContain('Toronto, ON');
});

it('updates a residence without changing an employer city, unrelated words or private links', () => {
  const before = { name: 'Dev', email: 'dev.team@example.com', location: 'Toronto, ON',
    summary: 'Developer based in Toronto. Worked with Toronto clients. Contact dev.team@example.com.' };
  expect(syncContactSummary(before, { ...before, name: 'Sam', location: 'Hamilton, ON' }))
    .toBe('Developer based in Hamilton. Worked with Toronto clients. Contact dev.team@example.com.');
  expect(syncContactSummary(before, { ...before, website: 'example.org' })).toBe(before.summary);
  expect(syncContactSummary({ name: 'Dev' }, { name: 'Sam' })).toBeUndefined();
});

it('gives summary suggestions the current identity and excludes the old uploaded summary', () => {
  const draft: CanonicalResume = {
    basics: { name: 'Sam', summary: 'Created reports.', headline: 'Web Developer', location: 'Hamilton',
      email: 'sam@example.com', phone: '555-1122' },
    experience: [], projects: [], skills: [], education: [], certifications: [], languages: [],
  };
  const target = editTargets(draft)[0];
  expect(target.original).toBe('Created reports.');
  const context = draftSummaryContext(draft.basics, 'Use SQL', [...target.evidence, 'SQL '.repeat(1000)], [], 'SQL');
  expect(context.evidence).toContain('Web Developer');
  expect(context.evidence).toContain('Hamilton');
  expect(context.evidence).not.toMatch(/Toronto|sam@example|555-1122/);
  expect(context.evidence.length).toBeLessThanOrEqual(4000);
});

it('uses a newly added headline for a matching opening role and preserves historical references', () => {
  const before = { name: 'Sam', summary: 'Software Developer with experience in billing. Started as a Software Developer.' };
  expect(syncContactSummary(before, { ...before, headline: 'Web Developer' }, 'Software Developer'))
    .toBe('Web Developer with experience in billing. Started as a Software Developer.');
});

it('counts overlapping employment months once and ignores incomplete and future dates', () => {
  const role = { title: 'Developer', company: 'Example', description: '', highlights: [], technologies: [], current: false };
  const now = new Date('2023-12-14T12:00:00Z');
  expect(experienceMonths([
    { ...role, startDate: 'Feb 2021', endDate: 'Aug 2021' },
    { ...role, startDate: '2021-08', current: true },
    { ...role, startDate: '2024-01', endDate: '2024-04' },
  ], now)).toBe(35);
  expect(experienceMonths([{ ...role, startDate: '2021', endDate: '2023' }], now)).toBeUndefined();
});
