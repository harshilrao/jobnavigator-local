import { auditJobKeywordCoverage, CanonicalResumeSchema, findJobKeywords, resumeKeywordEvidence } from '@jobnavigator/shared';
import { describe, expect, it } from 'vitest';
import { isGroundedRewrite } from '../src/modules/resumes/tailor/resumeRewritePolicy';
import { sourceResumeFacts, suggestSourceSummary } from '../src/modules/resumes/tailor/sourceResumeFacts';

it('recovers named entries under an uploaded Projects heading when extraction omits them', () => {
  const resume = CanonicalResumeSchema.parse({ basics: { name: 'Morgan Chen' } });
  const facts = sourceResumeFacts(resume, [
    'Academic Projects',
    'Service Dashboard',
    '• Built filters for weekly reports.',
    'Technologies: TypeScript',
    'Inventory Tracker — Created a searchable catalog.',
    'Skills',
    'SQL',
  ].join('\n'));

  expect(facts.projects).toMatchObject([
    { name: 'Service Dashboard', highlights: ['Built filters for weekly reports.'], technologies: ['TypeScript'] },
    { name: 'Inventory Tracker', description: 'Created a searchable catalog.' },
  ]);
});

it('recovers an uploaded summary and uses documented facts for a fallback suggestion', () => {
  const resume = CanonicalResumeSchema.parse({
    basics: { name: 'Morgan Chen' },
    skills: [{ name: 'TypeScript' }, { name: 'Kubernetes' }],
  });
  const source = 'Professional Summary: Developer focused on support dashboards.\nTechnical Skills\nTypeScript';
  expect(sourceResumeFacts(resume, source).basics.summary).toBe('Developer focused on support dashboards.');
  expect(suggestSourceSummary(resume, 'Skills\nTypeScript')).toBe('Skills include TypeScript.');
});

it('keeps academic entries under education and moves source honors into certifications', () => {
  const resume = CanonicalResumeSchema.parse({
    basics: { name: 'Morgan Chen' },
    education: [{ degree: 'Dean’s List', institution: 'Sample University' }],
    certifications: [
      { name: 'Bachelor of Science', issuer: 'Sample University' },
      { name: 'First Aid Certificate', issuer: 'Sample University' },
    ],
  });
  const facts = sourceResumeFacts(resume, [
    'Education', 'Bachelor of Science, Sample University', 'Achievements & Honours', 'Dean’s List',
    'Certifications', 'First Aid Certificate, Sample University',
  ].join('\n'));
  expect(facts.education.map(entry => entry.degree)).toEqual(['Bachelor of Science']);
  expect(facts.certifications.map(entry => entry.name)).toEqual(['First Aid Certificate', 'Dean’s List']);
});

describe('Job keyword coverage', () => {
  it('uses complete terms and recognizes common equivalents', () => {
    const posting = 'Build in JavaScript and C++ with Amazon Web Services, Postgres, and .NET. Help our team go faster.';
    const keywords = findJobKeywords(posting, ['Java', 'C', 'Go', 'Python', 'aws']);
    expect(keywords).toEqual(['.NET', 'AWS', 'C++', 'JavaScript', 'PostgreSQL']);
  });

  it('includes additional job-specific terms only when the posting contains them', () => {
    const posting = 'Experience with customs brokerage and freight claims required.';
    const keywords = findJobKeywords(posting, ['customs brokerage', 'freight claims', 'export compliance', 'skills']);
    expect(keywords).toEqual(['customs brokerage', 'freight claims']);
  });

  it('distinguishes visible draft evidence, upload-only evidence, and unverified terms', () => {
    const source = {
      basics: {},
      skills: [{ name: 'Postgres' }, { name: 'Invented database' }],
      experience: [],
      education: [],
      projects: [],
      certifications: [],
      languages: [],
    };
    const draft = {
      ...source,
      experience: [{
        title: 'Engineer',
        description: 'Built services for inventory.',
        highlights: [],
        technologies: [],
        suggested_bullets: ['Deployed every service on Kubernetes.'],
      }],
    };
    const report = auditJobKeywordCoverage(
      ['PostgreSQL', 'Airflow', 'Kubernetes', 'Invented database'],
      source, draft, 'Engineered data flows in Airflow.\nSkills: Postgres',
    );
    expect(report.keywords).toEqual([
      {
        keyword: 'PostgreSQL',
        source: { section: 'Skills', excerpt: 'Postgres' },
        draft: { section: 'Skills', excerpt: 'Postgres' },
      },
      {
        keyword: 'Airflow',
        source: { section: 'Original document', excerpt: 'Engineered data flows in Airflow.' },
        draft: null,
      },
      { keyword: 'Kubernetes', source: null, draft: null },
      { keyword: 'Invented database', source: null, draft: { section: 'Skills', excerpt: 'Invented database' } },
    ]);
    const reviewed = { ...draft, skills: [] };
    expect(resumeKeywordEvidence(reviewed, ['PostgreSQL']).size).toBe(0);
  });
});

describe('Resume rewrite safeguards', () => {
  it('requires evidence for new claims even when they have no metrics or job keywords', () => {
    expect(isGroundedRewrite('Built dashboards.', 'Led the dashboard team.', [], ['Software Developer'])).toBe(false);
    expect(isGroundedRewrite('', 'Developer with dashboard experience.', [], ['Developer', 'Built dashboards.'])).toBe(true);
    expect(isGroundedRewrite('', 'Managed a customer support team.', [], ['Developer', 'Built dashboards.'])).toBe(false);
  });

  it('retains documented metrics and role-specific terms through a rewording', () => {
    expect(isGroundedRewrite(
      'Built an AWS service for 1,200 users.',
      'Delivered the service on Amazon Web Services to 1200 users.',
      ['AWS'], [],
    )).toBe(true);
  });

  it('keeps the original when a rewrite fabricates numbers or changes units', () => {
    const original = 'Helped serve 10 customers.';
    expect(isGroundedRewrite(original, 'Helped serve 100 customers.', [], [])).toBe(false);
    expect(isGroundedRewrite(original, 'Increased sales by 10%.', [], [])).toBe(false);
    expect(isGroundedRewrite('Increased sales by 10%', 'Increased sales by ten percent.', [], [])).toBe(false);
    expect(isGroundedRewrite(original, 'Helped customers.', [], [])).toBe(false);
  });

  it('uses supporting evidence specific to the role and uploaded resume', () => {
    const original = 'Built an inventory management service.';
    const proposed = 'Built an inventory management service in Go with Kubernetes.';
    const keywords = ['Inventory management', 'Go', 'Kubernetes'];
    expect(isGroundedRewrite(original, proposed, keywords, [])).toBe(false);
    expect(isGroundedRewrite(original, proposed, keywords, ['Go', 'Kubernetes'], 'Skills: Golang')).toBe(false);
    expect(isGroundedRewrite(original, proposed, keywords, ['Go', 'Kubernetes'], 'Skills: Golang and Kubernetes')).toBe(true);
    expect(isGroundedRewrite(original, 'Built a service.', keywords, [])).toBe(false);
    expect(isGroundedRewrite(
      'Developer with no professional experience with Kubernetes.',
      'Developer with Kubernetes experience.',
      ['Kubernetes'], [],
    )).toBe(false);
  });
});
