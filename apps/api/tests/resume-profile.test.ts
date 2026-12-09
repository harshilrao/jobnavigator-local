import { Document, Packer, Paragraph } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupResumeSkills, ResumeProfileSchema } from '@jobnavigator/shared';
import { callLLMWithJson, getLLMConfig } from '../src/modules/ai/llm/llmClient';
import { upsertPersona } from '../src/modules/persona/persona.service';
import { importResumeProfile, saveResumeProfile } from '../src/modules/persona/resumeProfile.service';
import { extractCanonicalResume } from '../src/modules/resumes/tailor/resumeTailor.service';
import { detectAndCategorizeResumeSkills } from '../src/modules/resumes/tailor/resumeSkillCategories';

vi.mock('../src/modules/ai/llm/llmClient', () => ({ getLLMConfig: vi.fn(), callLLMWithJson: vi.fn() }));
vi.mock('../src/modules/persona/persona.service', () => ({ getPersona: vi.fn(), upsertPersona: vi.fn() }));
vi.mock('../src/modules/resumes/tailor/resumeTailor.service', () => ({ extractCanonicalResume: vi.fn() }));

const resume = {
  basics: { name: 'Morgan Chen', location: 'Toronto, Ontario, Canada' },
  skills: [{ name: 'TypeScript' }], experience: [], projects: [],
  education: [{ institution: 'Example College', degree: 'Diploma', startDate: '2020', endDate: '2022', highlights: [] }],
  certifications: [], awards: [{ name: 'Service Award', issuer: '', date: '2023-05' }], languages: [],
};

describe('Resume Profile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(extractCanonicalResume).mockResolvedValue(resume);
  });

  it.each(['resume.md', 'resume.pdf', 'resume.docx'])('extracts and previews %s without saving it', async originalname => {
    const text = 'Morgan Chen';
    let buffer = Buffer.from('# ' + text);
    if (originalname.endsWith('.pdf')) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(text);
      buffer = Buffer.from(await pdf.save());
    } else if (originalname.endsWith('.docx')) {
      buffer = Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] })));
    }
    const profile = await importResumeProfile('owner', { originalname, buffer });
    expect(extractCanonicalResume).toHaveBeenCalledWith(undefined, expect.stringContaining(text));
    expect(profile.details).toEqual({
      firstName: 'Morgan', lastName: 'Chen', streetAddress: '', city: 'Toronto', region: 'Ontario', country: 'Canada',
    });
    expect(profile.resume.education[0].startDate).toBe('2020');
    expect(profile.resume.awards?.[0].date).toBe('2023-05');
    expect(upsertPersona).not.toHaveBeenCalled();
  });

  it('rejects empty files before invoking the resume model', async () => {
    await expect(importResumeProfile('owner', { originalname: 'resume.md', buffer: Buffer.from('  ') }))
      .rejects.toMatchObject({ statusCode: 422 });
    expect(getLLMConfig).not.toHaveBeenCalled();
  });

  it('groups skills in pasted notes and keeps only names found in the source', async () => {
    vi.mocked(callLLMWithJson).mockImplementation(async (_messages, _config, options) => options?.schema?.parse({
      skills: [
        { name: 'python', category: 'Programming Languages' },
        { name: 'C', category: 'Programming Languages' },
        { name: 'C++', category: 'Programming Languages' },
        { name: 'node', category: 'Backend Frameworks and Runtimes' },
        { name: 'Node.js', category: 'Backend Frameworks and Runtimes' },
        { name: 'PostgreSQL', category: 'Databases' },
        { name: 'React', category: 'Programming Languages' },
        { name: 'Terraform', category: 'Infrastructure as Code' },
        { name: 'Azure', category: 'Cloud and Infrastructure' },
        { name: 'Python', category: 'Scripting' },
      ],
    }));
    const text = 'I used Python and C++. My Node.js services query PostgreSQL. I also worked with React and Terraform.';
    expect(await detectAndCategorizeResumeSkills('owner', text)).toEqual([
      { name: 'Python', category: 'Programming Languages' },
      { name: 'C++', category: 'Programming Languages' },
      { name: 'Node.js', category: 'Backend Frameworks and Runtimes' },
      { name: 'PostgreSQL', category: 'Databases and Query Languages' },
      { name: 'React', category: 'Frontend Technologies' },
      { name: 'Terraform', category: 'Infrastructure as Code' },
    ]);
    expect(callLLMWithJson).toHaveBeenCalledWith(expect.arrayContaining([
      { role: 'user', content: JSON.stringify({ text }) },
    ]), undefined, expect.anything());
  });

  it('preserves every listed skill and corrects categories when the result is categorized again', async () => {
    const text = [
      '## Technical Skills',
      '**Languages:** JavaScript, TypeScript, Python, Apex, SOQL, C, C++, and C#',
      'Salesforce: Lightning Web Components (LWC), Flow Builder, Salesforce CLI (SFDX), Profiles, Permission Sets, Sharing Rules, Record Types',
      'Frontend',
      '- React, Next.js, Tailwind CSS',
      'Backend: Node.js, Express.js, FastAPI',
      'Databases: PostgreSQL, MongoDB, Redis',
      'Cloud & DevOps: AWS (EC2, S3) | Docker | Kubernetes | Terraform | GitHub Actions | CI/CD',
      'Testing: Jest; Playwright; Cypress',
    ].join('\n');
    const expected = [
      { category: 'Salesforce Development', names: ['Apex', 'SOQL', 'Lightning Web Components (LWC)', 'Flow Builder', 'Salesforce CLI (SFDX)'] },
      { category: 'Salesforce Security and Administration', names: ['Profiles', 'Permission Sets', 'Sharing Rules', 'Record Types'] },
      { category: 'Cloud and Infrastructure', names: ['AWS (EC2, S3)', 'Docker', 'Kubernetes'] },
      { category: 'Infrastructure as Code', names: ['Terraform'] },
      { category: 'DevOps and CI/CD', names: ['GitHub Actions', 'CI/CD'] },
      { category: 'Programming Languages', names: ['JavaScript', 'TypeScript', 'Python', 'C', 'C++', 'C#'] },
      { category: 'Databases and Query Languages', names: ['PostgreSQL', 'MongoDB', 'Redis'] },
      { category: 'Frontend Technologies', names: ['React', 'Next.js', 'Tailwind CSS'] },
      { category: 'Backend Frameworks and Runtimes', names: ['Node.js', 'Express.js', 'FastAPI'] },
      { category: 'Testing and debugging', names: ['Jest', 'Playwright', 'Cypress'] },
    ];
    const groups = groupResumeSkills(await detectAndCategorizeResumeSkills('owner', text));
    expect(groups).toEqual(expected);
    const regrouped = groups.map(({ category, names }) => category + ': ' + names.join(', ')).join('\n');
    expect(groupResumeSkills(await detectAndCategorizeResumeSkills('owner', regrouped))).toEqual(expected);
    expect(callLLMWithJson).not.toHaveBeenCalled();
  });

  it('uses AI for unfamiliar skills and notes without dropping listed items the model omits', async () => {
    vi.mocked(callLLMWithJson).mockImplementation(async (_messages, _config, options) => options?.schema?.parse({
      skills: [
        { name: 'Zed', category: 'Programming Editors' },
        { name: 'Pact', category: 'Test Automation' },
        { name: 'Tools', category: 'Development Tools' },
        { name: 'Azure', category: 'Cloud' },
      ],
    }));
    const notes = 'I used Pact for contract testing.';
    const text = 'Programming Languages: Python, Zed\nTools: jq\n' + notes;
    expect(await detectAndCategorizeResumeSkills('owner', text)).toEqual([
      { name: 'Python', category: 'Programming Languages' },
      { name: 'Zed', category: 'Programming Editors' },
      { name: 'jq', category: 'Tools' },
      { name: 'Pact', category: 'Testing and debugging' },
    ]);
    expect(callLLMWithJson).toHaveBeenCalledWith(expect.arrayContaining([
      { role: 'user', content: JSON.stringify({ text: notes, listedSkills: ['Zed', 'jq'] }) },
    ]), undefined, expect.anything());
  });

  it('groups comma-separated skills with Markdown line breaks without AI', async () => {
    const text = [
      'Windows, macOS, Linux',
      'APEX, Java, JavaScript, HTML, CSS, C, C#',
      'Python, jQuery, SASS, AJAX, JSON, EJS',
      'Node.js, SOQL, MongoDB, MySQL, PostgreSQL, DynamoDB',
      'VS Code, Eclipse, BlueJ, Visual Studio, Sublime Text, Heroku',
      'GitHub, GitLab, VM, AWS (IAM, S3, Lambda, VPC), Kubernetes (Fundamentals)',
      'JIRA',
    ].join(',\\\n');

    const groups = groupResumeSkills(await detectAndCategorizeResumeSkills('owner', text));
    expect(Object.fromEntries(groups.map(({ category, names }) => [category, names]))).toEqual({
      'Operating Systems': ['Windows', 'macOS', 'Linux'],
      'Salesforce Development': ['APEX', 'SOQL'],
      'Programming Languages': ['Java', 'JavaScript', 'C', 'C#', 'Python'],
      'Frontend Technologies': ['HTML', 'CSS', 'jQuery', 'SASS', 'EJS'],
      'APIs and Web Technology': ['AJAX', 'JSON'],
      'Backend Frameworks and Runtimes': ['Node.js'],
      'Databases and Query Languages': ['MongoDB', 'MySQL', 'PostgreSQL', 'DynamoDB'],
      'Development Tools': ['VS Code', 'Eclipse', 'BlueJ', 'Visual Studio', 'Sublime Text'],
      'Cloud and Infrastructure': ['Heroku', 'VM', 'AWS (IAM, S3, Lambda, VPC)', 'Kubernetes (Fundamentals)'],
      'Version Control and Collaboration': ['GitHub', 'GitLab', 'JIRA'],
    });
    expect(getLLMConfig).not.toHaveBeenCalled();
    expect(callLLMWithJson).not.toHaveBeenCalled();
  });

  it('preserves explicitly listed skills when the AI categorizer fails', async () => {
    vi.mocked(callLLMWithJson).mockRejectedValueOnce(new Error('Provider unavailable'));

    expect(await detectAndCategorizeResumeSkills('owner', 'Frontend: React, Stencil\nTools: jq, fd\nbat, fzf'))
      .toEqual([
        { name: 'React', category: 'Frontend Technologies' },
        { name: 'Stencil', category: 'Frontend Technologies' },
        { name: 'jq', category: 'Tools' },
        { name: 'fd', category: 'Tools' },
        { name: 'bat', category: undefined },
        { name: 'fzf', category: undefined },
      ]);
  });

  it('writes the saved contact, structured address and canonical resume together', async () => {
    const profile = ResumeProfileSchema.parse({
      details: { firstName: ' Morgan ', lastName: 'Chen', streetAddress: '1 Test Street', city: 'Toronto', region: 'Ontario', country: 'Canada' },
      resume,
    });
    const saved = await saveResumeProfile('owner', profile);
    expect(upsertPersona).toHaveBeenCalledWith('owner', expect.objectContaining({
      fullName: 'Morgan Chen', resumeProfileDetails: profile.details, resumeContent: saved.resume,
    }));
    expect(saved.resume.basics.location).toBe('Toronto, Ontario, Canada');
    expect(saved.resume.education).toEqual(profile.resume.education);
    expect(saved.ready).toBe(true);
  });
});
