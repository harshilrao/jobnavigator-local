import { suggestJobSummary } from '../src/modules/resumes/tailor/summarySuggestion';
import { experienceMonths, auditJobKeywordCoverage, CanonicalResumeSchema, classifyJobKeywords, findJobKeywords, resumeEntry, resumeKeywordEvidence } from '@jobnavigator/shared';
import { describe, expect, it } from 'vitest';
import { isGroundedRewrite } from '../src/modules/resumes/tailor/resumeRewritePolicy';
import { sourceResumeFacts, selectSummarySentences, suggestSourceSummary } from '../src/modules/resumes/tailor/sourceResumeFacts';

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

it('merges repeated education records and preserves separate qualifications at the same college', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Sample Candidate' }, education: [
      { institution: 'Example', degree: 'Diploma in Computing', fieldOfStudy: 'Computing', highlights: ['Diploma in Computing', 'Completed a capstone.'] },
      { institution: 'Example College', degree: 'Diploma', fieldOfStudy: 'Computing', endDate: '2024', highlights: ['Completed a capstone.', 'Earned a scholarship.'] },
      { institution: 'Example College', degree: 'Diploma', fieldOfStudy: 'Networking', endDate: '2024' },
    ],
  });
  const resume = sourceResumeFacts(parsed, 'Education\nDiploma in Computing, Example College\n2024\nDiploma in Networking, Example College\n2024');
  expect(resume.education).toEqual([
    expect.objectContaining({ institution: 'Example College', degree: 'Diploma in Computing', fieldOfStudy: undefined,
      endDate: '2024', highlights: ['Completed a capstone.', 'Earned a scholarship.'] }),
    expect.objectContaining({ institution: 'Example College', degree: 'Diploma', fieldOfStudy: 'Networking', endDate: '2024' }),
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

it('copies the explicit skills list and keeps tool usage under its original entry', () => {
  const parsed = CanonicalResumeSchema.parse({
    basics: { name: 'Morgan Chen' },
    skills: ['Kubernetes', 'Docker', 'SQL', 'Cloud', 'Salesforce'].map(name => ({ name, category: 'AI generated' })),
    experience: [{ company: 'Northline', title: 'Developer', startDate: '2021', description: '', technologies: ['Docker'] }],
  });
  const resume = sourceResumeFacts(parsed, [
    'Work Experience', 'Northline | Developer', 'Technologies: Docker',
    'Technical Skills: Programming Languages: TypeScript (beginner), C++; Cloud: Kubernetes fundamentals, AWS (EC2, S3)',
    'Tools: Git, git', 'Expert', 'No experience with: Terraform, Azure',
    'Beginner: Swift', 'Rust: Intermediate', 'Tools: Never used Helm, Ansible',
    'Education', 'SQL coursework', 'Projects', 'Evaluated Salesforce',
  ].join('\n'));
  expect(resume.skills).toEqual([
    { name: 'TypeScript (beginner)', category: 'Programming Languages' },
    { name: 'C++', category: 'Programming Languages' },
    { name: 'Kubernetes fundamentals', category: 'Cloud' },
    { name: 'AWS (EC2, S3)', category: 'Cloud' },
    { name: 'Git', category: 'Tools' },
    { name: 'Swift (Beginner)', category: undefined },
    { name: 'Rust (Intermediate)', category: undefined },
  ]);
  expect(resume.experience[0].technologies).toEqual(['Docker']);
  expect(sourceResumeFacts(parsed, 'Work Experience\nNorthline | Developer\nTechnologies: Docker').skills).toEqual([]);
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

it.each([
  'Developer, Northline & Co.',
  'Northline & Co. | Developer',
  'Developer at Northline & Co.',
  'Developer\nEmployer: Northline & Co.',
])('recovers a missing employer from %s in Work Experience', heading => {
  const parsed = CanonicalResumeSchema.parse({ basics: { name: 'Morgan' }, experience: [
    { company: '', title: 'Developer', startDate: '2021', description: '' },
  ] });
  const facts = sourceResumeFacts(parsed, `Work Experience\n${heading}\nProjects\nDeveloper | Southline`);
  expect(facts.experience[0]).toMatchObject({ title: 'Developer', company: 'Northline & Co.' });
});

it('leaves an employer blank when the same title belongs to multiple companies', () => {
  const parsed = CanonicalResumeSchema.parse({ basics: { name: 'Morgan' }, experience: [
    { company: '', title: 'Developer', startDate: '2021', description: '' },
  ] });
  const facts = sourceResumeFacts(parsed, 'Work Experience\nDeveloper | Northline\nDeveloper | Southline');
  expect(facts.experience[0].company).toBe('');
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

it('allows a personal voice in summaries without accepting new claims or weakening bullet checks', () => {
  const facts = ['Built dashboards for support teams.'];
  const edit = (text: string) => isGroundedRewrite('', text, ['Kubernetes'], facts, undefined, 'summary');
  expect(edit('I built dashboards for support teams.')).toBe(true);
  expect(edit('I built 10 dashboards for support teams.')).toBe(false);
  expect(edit('I built dashboards with Kubernetes.')).toBe(false);
  expect(isGroundedRewrite('', 'I built dashboards.', [], facts)).toBe(false);
});

it('keeps the introduction and relevant complete source sentences without duplicating claims', () => {
  const source = 'I build internal tools. I helped with events. I built SQL reports. I built SQL reports. I tested APIs.';
  expect(selectSummarySentences(source, ['SQL', 'APIs'])).toBe('I build internal tools. I built SQL reports. I tested APIs.');
  expect(selectSummarySentences('I build tools. ' + 'Long '.repeat(60) + 'sentence. I maintain SQL reports.', ['SQL']))
    .toBe('I build tools. I maintain SQL reports.');
  expect(selectSummarySentences('', [])).toBeUndefined();
});

it('distinguishes alternative languages and nice-to-have platforms in flattened job listings', () => {
  const jd = 'Required Skills/Experience Customer Service and problem resolution skills Quality Assurance Testing and Validation Experience Development experience (any language ie Javascript, Java, PHP, CSS, HTML) Microsoft SQL Server, Oracle and MySQL Nice to have: IIS Server, Linux and Unix Experience';
  const terms = findJobKeywords(jd);
  expect(Object.fromEntries(classifyJobKeywords(jd, terms, terms))).toMatchObject({
    Java: 'High', JavaScript: 'High', CSS: 'High', HTML: 'High', Testing: 'Critical',
    'Customer service': 'Critical', MySQL: 'Critical', Linux: 'Low', Unix: 'Low',
  });
});

it('allows old durations to be omitted from summaries but not fabricated or dropped from bullets', () => {
  const original = 'Developer for 18 months.';
  expect(isGroundedRewrite(original, 'Developer.', [], [], undefined, 'summary')).toBe(true);
  expect(isGroundedRewrite(original, 'Developer for 3 years.', [], [], undefined, 'summary')).toBe(false);
  expect(isGroundedRewrite(original, 'Developer.', [], [])).toBe(false);
});

it('keeps an objective out of the headline and separates joined DOCX rows, projects and awards', () => {
  const objective = 'A strong team player with a passion for solving problems.';
  const source = [
    'Sample Candidate', 'OBJECTIVE', objective, 'CORE SKILLS', 'Tools: ArborFlow, PineDB', 'EDUCATION',
    'Certificate in Art | First College, Toronto | 01/2025 to 09/2025Diploma in Music | Second College, Ottawa | 01/2023 to 05/2024',
    'PROJECTS', 'MapKit', 'Built maps with ArborFlow.', 'GitHub: github.com/example/maps',
    'ACTIVITIES AND HONORS', 'Design Award | First College | 2025', 'Selected for the regional final.',
  ].join('\n');
  const result = sourceResumeFacts(CanonicalResumeSchema.parse({
    basics: { name: 'Sample Candidate', headline: objective },
    education: [{ degree: 'Certificate', fieldOfStudy: 'Art', institution: 'Certificate in Art | First College' }],
    projects: [{ name: 'MapKit', description: 'Built maps with ArborFlow.', technologies: ['ArborFlow', 'PineDB'] }],
    awards: [{ name: 'Design Award', issuer: 'Design Award | First College' }],
  }), source);
  expect(result.basics.headline).toBeUndefined();
  expect(result.basics.summary).toBe(objective);
  expect(result.education).toMatchObject([
    { institution: 'First College', degree: 'Certificate', fieldOfStudy: 'Art', endDate: '2025-09' },
    { institution: 'Second College', degree: 'Diploma', fieldOfStudy: 'Music', startDate: '2023-01' },
  ]);
  expect(result.projects).toMatchObject([{ technologies: ['ArborFlow'], url: 'https://github.com/example/maps' }]);
  expect(result.awards).toMatchObject([{ name: 'Design Award', issuer: 'First College', date: '2025', description: 'Selected for the regional final.' }]);
});

it('resets optional priority at a separate required skills/experience heading', () => {
  const jd = 'Nice to have:\nLinux\nRequired Skills/Experience\nCustomer service\nTesting\nNice to have:\nUnix';
  expect(Object.fromEntries(classifyJobKeywords(jd, findJobKeywords(jd)))).toMatchObject({
    Linux: 'Low', 'Customer service': 'Critical', Testing: 'Critical', Unix: 'Low',
  });
});

it('uses contributions and total months when automatic suggestions repeat a tool list', async () => {
  const months = experienceMonths([
    { startDate: '02/2021', endDate: '07/2021', current: false },
    { startDate: '08/2021', endDate: '12/2023', current: false },
  ]);
  expect(months).toBe(35);
  const result = await suggestJobSummary({
    automatic: true, original: 'A strong team player with a passion for testing.', terms: ['Testing', 'HTML'],
    focus: ['Testing', 'HTML'], targetTitle: 'Web Developer', duration: 'over 2 years', experienceMonths: months,
    facts: 'Built HTML storefronts for retail clients.\nPerformed testing before each shop launch.', evidence: 'HTML\nCSS',
  }, async () => ({ text: 'Web Developer focused on HTML, CSS, and testing.' }));
  expect(result.text).toBe('Web Developer with over 2 years of overall professional experience. Built HTML storefronts for retail clients. Performed testing before each shop launch.');
});
