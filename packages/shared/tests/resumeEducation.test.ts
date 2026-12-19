import { expect, it } from 'vitest';
import { normalizeResumeEducation } from '../src/resumeEducation';

const degree = { degree: 'Bachelor of Engineering (B.E.)', fieldOfStudy: 'Information Technology',
  institution: 'SAL College of Engineering', location: 'Ahmedabad, India', startDate: '2017-07', endDate: '2021-06',
  highlights: ['Coursework in databases'] };
const shifted = { ...degree, degree: 'Bachelor', institution: 'Bachelor of Engineering (B.E.)',
  location: 'SAL College of Engineering, Ahmedabad', highlights: ['Software engineering project'] };

it('repairs a shifted degree row, preserves the city and merges both sets of details in either order', () => {
  for (const rows of [[shifted, degree], [degree, shifted]]) {
    const cleaned = normalizeResumeEducation(rows);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]).toEqual({ ...degree, highlights: expect.arrayContaining([...degree.highlights, ...shifted.highlights]) });
    expect(normalizeResumeEducation(cleaned)).toEqual(cleaned);
  }
  expect(shifted.degree).toBe('Bachelor');
});

it('keeps unrelated degrees, dates, schools and campuses separate', () => {
  for (const change of [{ fieldOfStudy: 'Civil Engineering' }, { degree: 'Bachelor of Science' },
    { endDate: '2024-06' }, { institution: 'Other College' }, { location: 'Delhi, India' }]) {
    expect(normalizeResumeEducation([shifted, { ...degree, ...change }])).toHaveLength(2);
  }
  expect(normalizeResumeEducation([{ ...degree, degree: 'Bachelor of Engineering' }, degree])).toHaveLength(1);
});
