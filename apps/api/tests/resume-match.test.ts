import { expect, it, vi } from 'vitest';
import { resumeMatch, resumeQuality, matchTarget } from '@jobnavigator/shared';
import { improveMatch } from '../src/modules/resumes/tailor/improveMatch';

const draft = {
  basics: { name: 'Morgan', email: 'm@example.com', summary: 'Developer building storefronts with HTML. Tested checkout changes. Updated the site.' },
  skills: [{ name: 'HTML', category: 'Web' }], education: [], languages: [], certifications: [], projects: [],
  experience: [{ company: 'Shop', title: 'Developer', startDate: '2020', current: true, description: '',
    highlights: ['Built HTML storefronts and tested checkout changes.'], technologies: [] }],
};
const jd = 'Required: HTML, Quality assurance';
const improved = 'Built HTML storefronts and performed quality assurance on checkout changes.';
const rewrite = { id: 'experience0.0', text: improved };

it('keeps resume quality independent of job fit and ignores layout and completeness for ranking', () => {
  const short = { ...draft, basics: { ...draft.basics, email: '' },
    experience: [{ ...draft.experience[0], highlights: ['Built HTML storefronts.'] }] };
  expect(resumeQuality(short).score).toBe(0);
  expect(resumeQuality(draft).score).toBe(100);
  expect(resumeMatch(short, jd, [])).toEqual(resumeMatch(draft, jd, []));
  expect(resumeMatch(short, jd, [])).toMatchObject({ score: 50, earned: 35, total: 70 });
  expect(resumeMatch(draft, 'Required: Oracle', []).score).toBe(0);
  expect(resumeMatch(short, 'Required: HTML', []).score).toBe(100);
});

it('includes a four-of-five job match at the 80% cutoff regardless of contact details', () => {
  const skills = 'HTML, CSS, JavaScript and SQL';
  const resume = { ...draft, basics: { name: 'Alex', summary: skills },
    experience: [{ ...draft.experience[0], highlights: ['Built websites using ' + skills] }] };
  const match = resumeMatch(resume, 'Required: HTML, CSS, JavaScript, SQL, Python', []);
  expect(match.score).toBe(matchTarget);
  expect(resumeQuality(resume).score).toBeLessThan(matchTarget);
});

it('counts alternatives once, discounts preferences and skips rewriting when already above target', async () => {
  const description = 'Required skills: one of HTML, CSS or JavaScript. Nice to have: PHP.';
  const match = resumeMatch(draft, description, []);
  expect(match.score).toBeGreaterThanOrEqual(matchTarget);
  expect(match.score).toBeLessThan(100);
  expect(match.missing).toEqual([]);
  const generate = vi.fn();
  await improveMatch(draft, description, [], generate);
  expect(generate).not.toHaveBeenCalled();
});

it('uses real changes to reach the target and stops after the first successful pass', async () => {
  const generate = vi.fn().mockResolvedValue({ edits: [rewrite] });
  expect(resumeMatch(draft, jd, []).score).toBeLessThan(80);
  const result = await improveMatch(draft, jd, [], generate);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(resumeMatch(result, jd, []).score).toBeGreaterThanOrEqual(80);
  expect(result.experience[0].highlights[0]).toBe(improved);
  expect(draft.experience[0].highlights[0]).not.toBe(improved);
});

it('keeps the best draft below target after two attempts and rejects changed metrics and unknown fields', async () => {
  const description = jd + ', PHP, Linux, C++';
  const generate = vi.fn().mockResolvedValueOnce({ edits: [rewrite] }).mockResolvedValueOnce({ edits: [
    { ...rewrite, text: improved + ' Improved Linux and PHP by 95%.' }, { id: 'basics.name', text: 'New name' },
  ] });
  const best = await improveMatch(draft, description, [], generate);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(best.experience[0].highlights).toEqual([improved]);
  expect(best.basics.name).toBe('Morgan');
  expect(resumeMatch(best, description, []).score).toBeLessThan(80);
});

it('leaves the draft intact on provider failure or insufficient job information', async () => {
  const generate = vi.fn().mockRejectedValue(new Error('offline'));
  expect(await improveMatch(draft, jd, [], generate)).toBe(draft);
  expect(resumeMatch(draft, '', []).score).toBeNull();
  expect(await improveMatch(draft, '', [], generate)).toBe(draft);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('retains a useful edit when another edit introduces a generic summary', async () => {
  const generate = vi.fn().mockResolvedValue({ edits: [
    rewrite, { id: 'summary', text: 'Highly motivated HTML developer. A strong team player. Passionate about quality assurance.' },
  ] });
  const result = await improveMatch(draft, jd, [], generate);
  expect(result.experience[0].highlights).toEqual([improved]);
  expect(result.basics.summary).toBe(draft.basics.summary);
});

it('scores a named product once and recognizes action verbs for the work performed', () => {
  const work = { ...draft, experience: [{ ...draft.experience[0], highlights: ['Tested and debugged storefront updates.'] }] };
  const jd = 'Required: SQL Server, Testing, Troubleshooting';
  expect(resumeMatch(work, jd, []).missing).toEqual(['SQL Server']);
  expect(resumeMatch(work, jd + ', SQL', []).missing).toEqual(['SQL', 'SQL Server']);
});
