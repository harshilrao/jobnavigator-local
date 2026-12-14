import { expect, it } from 'vitest';
import { categoryForNewSkill, groupResumeSkills } from '../src/resumePresentation';

it('uses the existing web resume headings without treating all languages as front-end skills', () => {
  const skills = [
    { name: 'JavaScript', category: 'Front-End' },
    { name: 'MongoDB', category: 'Back-End and Database' },
  ];
  expect(categoryForNewSkill('AJAX', skills)).toBe('Front-End');
  expect(categoryForNewSkill('MySQL', skills)).toBe('Back-End and Database');
  expect(categoryForNewSkill('Java', skills)).toBe('Programming Languages');
});

it('assigns default categories to missing web posting terms without duplicate skills', () => {
  const names = ['AJAX', 'ajax', 'Microsoft Access', 'SQL Server', 'Oracle', 'WordPress', 'Linux', 'Unix', 'IIS', 'Apache', 'Testing'];
  expect(groupResumeSkills(names.map(name => ({ name })))).toEqual([
    { category: 'Frontend Technologies', names: ['AJAX'] },
    { category: 'Databases and Query Languages', names: ['Microsoft Access', 'SQL Server', 'Oracle'] },
    { category: 'Content Management and E-commerce', names: ['WordPress'] },
    { category: 'Operating Systems', names: ['Linux', 'Unix'] },
    { category: 'Web Servers', names: ['IIS', 'Apache'] },
    { category: 'Testing and debugging', names: ['Testing'] },
  ]);
});
