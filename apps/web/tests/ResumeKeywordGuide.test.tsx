import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ResumeKeywordGuide } from '@/components/ResumeKeywordGuide';
import { sectionKeywords } from '@/components/sectionKeywords';
import type { CanonicalResume } from '@/lib/api';

afterEach(cleanup);

it('tracks each section independently and counts a shared term only once overall', () => {
  const draft: CanonicalResume = {
    basics: { name: 'Alex', summary: 'Web development and testing.' },
    skills: [{ name: 'JavaScript' }], projects: [], education: [], certifications: [], languages: [],
    experience: [{ title: 'Developer', company: 'Store', startDate: '2021', current: false,
      description: '', highlights: ['Troubleshot checkout issues.'], technologies: [] }],
  };
  const props = { jdText: 'Web development, testing, troubleshooting, JavaScript and HTML.', keywords: ['Javascript'] };
  const { rerender } = render(<ResumeKeywordGuide {...props} draft={draft} section="skills" />);
  const list = (name: string) => screen.getByRole('list', { name }).textContent;
  expect(list('Technical Skills covered')).toBe('JavaScript');
  expect(list('Technical Skills missing')).not.toContain('Troubleshooting');
  expect(list('Work Experience covered')).toContain('Troubleshooting');
  expect(list('Work Experience missing')).toContain('JavaScript');
  expect(screen.getByText(/4 of 5 job terms/)).toBeTruthy();
  const updated = { ...draft, experience: [{ ...draft.experience[0], highlights: ['Troubleshot JavaScript errors.'] }] };
  rerender(<ResumeKeywordGuide {...props} draft={updated} section="experience" />);
  expect(list('Work Experience covered')).toContain('JavaScript');
  expect(list('Summary missing')).toContain('JavaScript');
  expect(screen.getByText(/4 of 5 job terms/)).toBeTruthy();
});

it('keeps optional tools accessible beyond the priority bullet suggestions', () => {
  const { otherTools, coverage } = sectionKeywords('Required: CSS, HTML, PHP, SQL, JavaScript. Nice to have: Linux.', []);
  expect(coverage('skills').missing).toContain('Linux');
  expect(coverage('experience').missing).not.toContain('Linux');
  expect(otherTools).toContain('Linux');
});

it('does not fill project and education gaps with unrelated job tools', () => {
  const draft: CanonicalResume = {
    basics: { name: 'Alex', summary: 'Web Developer using HTML and CSS.' },
    skills: [], experience: [], certifications: [], languages: [],
    projects: [{ name: 'Billing', description: 'Built an app using HTML and CSS.', highlights: [], technologies: [] }],
    education: [{ institution: 'College', degree: 'Bachelor of Engineering', highlights: [] }],
  };
  const plan = sectionKeywords('Web development. HTML, CSS, Microsoft Access and Oracle.', [], draft, 'degree');
  expect(plan.coverage('projects').missing).toEqual([]);
  expect(plan.coverage('education').covered).toEqual(['degree']);
  expect(plan.coverage('education').missing).toEqual([]);
  expect(plan.coverage('summary').covered).toContain('Web development');
  expect(plan.coverage('summary').other).toContain('Oracle');
  expect(plan.coverage('skills').missing).toContain('Oracle');
});
