import { auditJobKeywordCoverage, CanonicalResumeSchema, classifyJobKeywords, findJobKeywords, resumeEntry, resumeKeywordEvidence } from '@jobnavigator/shared';
import { describe, expect, it } from 'vitest';
import { isGroundedRewrite } from '../src/modules/resumes/tailor/resumeRewritePolicy';
import { sourceResumeFacts, suggestSourceSummary } from '../src/modules/resumes/tailor/sourceResumeFacts';

it('retains colleges documented in the education section when the model misses them', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Morgan Chen' }, education: [{ degree: 'Diploma', institution: 'Humber College' }],
  });
  const resume = sourceResumeFacts(parsed, 'Education\nHumber College\nConestoga College\nSAL College of Engineering\nSkills\nGit');
  expect(resume.education).toMatchObject([
    { institution: 'Humber College', degree: 'Diploma' },
    { institution: 'Conestoga College', degree: '' },
    { institution: 'SAL College of Engineering', degree: '' },
  ]);
});

it('restores the institution when extraction copied the degree into both fields', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Sample Candidate' },
    education: [{ degree: 'Diploma in Computing', institution: 'Diploma in Computing', endDate: '2024' }],
  });
  const resume = sourceResumeFacts(parsed, 'Education\nExample College\nDiploma in Computing\n2024');
  expect(resume.education).toMatchObject([
    { institution: 'Example College', degree: 'Diploma in Computing', endDate: '2024' },
  ]);
});

it('recovers inline schools, the headline, the project URL, and recognition from the original layout', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Sample Candidate' },
    projects: [{ name: 'i-Bill', description: 'Built a billing application.' }],
    education: [{
      degree: 'Postgraduate Diploma',
      fieldOfStudy: 'Cloud Computing',
      institution: 'Postgraduate Diploma in Cloud Computing',
    }],
  });
  const resume = sourceResumeFacts(parsed, [
    'Sample Candidate',
    'Salesforce Developer',
    'Project',
    'i-Bill, Billing Application / https://github.com/example/i-bill',
    'Education',
    'Postgraduate Diploma in Cloud Computing, Humber College',
    'Postgraduate Diploma in Computer Application Development, Conestoga College',
    'Bachelor of Engineering in Information Technology, SAL College of Engineering',
    'Recognition',
    'Smart India Hackathon, Zonal-Level Selection',
    'SAL College of Engineering / May 2020',
  ].join('\n'));
  expect(resume.basics.headline).toBe('Salesforce Developer');
  expect(resume.education.map(entry => entry.institution)).toEqual(['Humber College', 'Conestoga College', 'SAL College of Engineering']);
  expect(resume.projects[0].url).toBe('https://github.com/example/i-bill');
  expect(resume.awards).toEqual([{ name: 'Smart India Hackathon, Zonal-Level Selection', issuer: 'SAL College of Engineering', date: 'May 2020' }]);
});

it('keeps distinct contributions and avoids repeating facts already stated in the description', () => {
  const entry = resumeEntry({
    description: 'Built a paperless billing application for internal users with TypeScript.',
    highlights: ['Built a paperless billing application.', 'Built a billing application for 20 users.'],
    technologies: ['TypeScript', 'LWC', 'Lightning Web Components (LWC)'],
  });
  expect(entry.highlights).toEqual(['Built a billing application for 20 users.']);
  expect(entry.technologies).toEqual(['TypeScript', 'LWC']);
  expect(entry.additionalTechnologies).toEqual(['LWC']);
});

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
    basics: { name: 'Morgan Chen', summary: 'A model paraphrase.' },
    skills: [{ name: 'TypeScript' }, { name: 'Kubernetes' }],
  });
  const source = 'Professional Summary: Developer focused on support dashboards.\nTechnical Skills\nTypeScript';
  expect(sourceResumeFacts(resume, source).basics.summary).toBe('Developer focused on support dashboards.');
  expect(suggestSourceSummary(resume, 'Skills\nTypeScript')).toBe('Skills include TypeScript.');
});

it('recovers the literal role bullets and contact email from a labelled upload', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Morgan' }, experience: [{ company: 'Northline', title: 'Developer', startDate: '2021', description: '', highlights: ['Made reports.'] }],
  });
  const facts = sourceResumeFacts(parsed, [
    'Morgan', 'Morgan@example.org', 'Work Experience', 'Developer | Northline', 'Hamilton | Aug 2021 – Dec 2023',
    '• Built the monthly billing reports.', '• Reviewed 12 releases.', 'Education', 'Sample College',
  ].join('\n'));
  expect(facts.experience[0].highlights).toEqual(['Built the monthly billing reports.', 'Reviewed 12 releases.']);
  expect(facts.basics.email).toBe('Morgan@example.org');
  expect(facts.experience[0]).toMatchObject({ location: 'Hamilton', startDate: '2021-08', endDate: '2023-12', current: false });
});

it('keeps academic entries under education and shows documented honors separately', () => {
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
  expect(facts.certifications.map(entry => entry.name)).toEqual(['First Aid Certificate']);
  expect(facts.awards?.map(entry => entry.name)).toEqual(['Dean’s List']);
});

describe('Job keyword coverage', () => {
  it('classifies distinct terms by posting priority and recognizes abbreviations', () => {
    const posting = 'Required skills:\n- AWS (Amazon Web Services)\nPreferred qualifications:\n- Python\nResponsibilities:\n- Use SQL\nNice to have:\n- Docker';
    const terms = findJobKeywords(posting);
    expect(Object.fromEntries(classifyJobKeywords(posting, terms))).toEqual({
      AWS: 'Critical',
      Docker: 'Low',
      Python: 'High',
      SQL: 'Medium',
    });
  });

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
