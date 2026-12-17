import { expect, it, vi } from 'vitest';
import { resumeMatch, matchTarget } from '@jobnavigator/shared';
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
