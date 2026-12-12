import { expect, it } from 'vitest';
import { summaryContext, summaryFocus } from '../src/resumeSummaryFocus';

it('preserves evidence from an earlier job and skills at the end of a long resume', () => {
  const jd = 'Web Developer. ' + 'Maintain site pages. '.repeat(310) +
    'Required skills: HTML, CSS, JavaScript and testing. Nice to have: Linux.';
  const evidence = [
    ...Array.from({ length: 150 }, (_, i) => 'Managed Salesforce billing configuration for product ' + i),
    'Built Shopify themes using HTML, CSS and JavaScript.', 'Helped with testing and deployment.',
  ];
  const context = summaryContext(jd, evidence);
  expect(context.evidence.length).toBeLessThanOrEqual(4000);
  expect(context.jdText.length).toBeLessThanOrEqual(6000);
  expect(context.evidence).toContain('Shopify');
  expect(context.evidence).toContain('testing');
  expect(context.focus.slice(0, 4).sort()).toEqual(['CSS', 'HTML', 'JavaScript', 'Testing']);
});

it('offers job keywords without matching resume evidence and prioritizes a selected term', () => {
  const jd = 'Java, JavaScript, Linux, SQL, MySQL, PHP';
  const { focus } = summaryFocus(jd, [], 'PHP');
  expect(focus[0]).toBe('PHP');
  expect(focus).toEqual(expect.arrayContaining(['SQL', 'Java', 'Linux', 'MySQL']));
  expect(summaryContext(jd, []).focus).toEqual(summaryContext(jd, ['SOQL']).focus);
});
