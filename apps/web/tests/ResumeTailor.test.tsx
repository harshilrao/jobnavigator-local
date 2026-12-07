import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';
import { ResumeTailorPage } from '@/pages/ResumeTailor';
import { Jobs } from '@/pages/Jobs';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  api.setSession(null);
  vi.restoreAllMocks();
});

it('finalizes sections in order, generates wording for the active section, and approves the reviewed resume', async () => {
  api.setSession({ accessToken: 'access', user: { id: 'owner', email: 'owner@example.com' } });
  vi.spyOn(api, 'getJobs').mockResolvedValue({ jobs: [], total: 0, page: 1, limit: 10, totalPages: 0 });
  vi.spyOn(api, 'listScrapeSessions').mockResolvedValue({ sessions: [] });
  const original: api.CanonicalResume = {
    basics: { name: 'Morgan Chen' },
    experience: [
      { title: 'Developer at Northline', company: 'Northline', startDate: '2022', current: false, description: '', highlights: ['Built reports.'], technologies: [] },
      { title: 'Analyst', company: 'Southline', startDate: '2020', current: false, description: '', highlights: ['Checked invoices.'], technologies: [] },
      {
        title: 'Reviewer', company: 'Eastline', startDate: '2018', current: false,
        description: 'Validated records. Supported monthly audits.',
        highlights: ['Validated records.', 'Validated&#x20;records!', 'Kept a changelog.'], technologies: [],
      },
    ],
    projects: [], skills: [{ name: 'SQL' }, { name: 'TypeScript' }],
    education: [
      { institution: 'The Northline College of Applied Arts and Technology', degree: 'Diploma in Data Analysis', fieldOfStudy: 'Data Analysis', highlights: [] },
      { institution: 'The Northline College of Applied Arts and Technology', degree: 'Diploma', fieldOfStudy: 'Data Analysis', highlights: [] },
    ],
    certifications: [], languages: [{ language: 'English', proficiency: 'fluent' }],
  };
  const proposed = {
    ...original,
    basics: { ...original.basics, summary: 'Developed dashboards.' },
    skills: [{ name: 'TypeScript' }, { name: 'SQL' }],
    experience: [...original.experience.slice(0, 2), {
      ...original.experience[2], highlights: ['Validated records.', 'Verified records.', 'Maintained a changelog.'],
    }],
  };
  const template = {
    id: 'template', ownerId: 'owner', name: 'ATS Standard', isDefault: true, isSystem: true, createdAt: '', updatedAt: '',
    htmlTemplate: [
      '<main><header><h1>{{basics.name}}</h1></header>',
      '{{#if basics.summary}}<section><h2>Professional Summary</h2><p>{{basics.summary}}</p></section>{{/if}}',
      '<section><h2>Skills</h2>{{#each skillGroups}}<p>{{category}}: {{join names ", "}}</p>{{/each}}</section>',
      '<section><h2>Work Experience</h2>{{#each experience}}<h3>{{experienceHeading title company}}</h3>{{#if description}}<p>{{description}}</p>{{/if}}{{#each highlights}}<p>{{this}}</p>{{/each}}{{/each}}</section>',
      '{{#if projects}}<section><h2>Projects</h2>{{#each projects}}<p>{{name}}</p>{{#each highlights}}<p>{{this}}</p>{{/each}}{{/each}}</section>{{/if}}',
      '<section><h2>Education</h2>{{#each education}}<h3>{{degree}}</h3><p>{{institution}}</p>{{/each}}</section>',
      '<section><h2>Languages</h2>{{#each languages}}<p>{{language}}</p>{{/each}}</section></main>',
    ].join(''), cssTemplate: '',
  };
  const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'job', title: 'Developer', companyName: 'Westline', description: 'Build dashboards with TypeScript.' } as api.JobView);
  vi.spyOn(api, 'getDocuments').mockResolvedValue([{
    id: 'uploaded', ownerId: 'owner', originalFilename: 'resume.docx', mimeType: wordType,
    documentType: 'resume', textExtractionStatus: 'complete', size: 100, checksum: '', createdAt: '',
  }]);
  const originalFile = vi.spyOn(api, 'getOriginalDocumentFile').mockResolvedValue(new Blob(['original'], { type: wordType }));
  vi.spyOn(api, 'getJobMatches').mockResolvedValue({ matches: [] });
  vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
  vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
  const launch = vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
  vi.spyOn(api, 'getTailorResult')
    .mockResolvedValueOnce({ runId: 'run', status: 'running' })
    .mockRejectedValueOnce(new TypeError('Network connection lost'))
    .mockResolvedValue({
    runId: 'run', status: 'completed',
    result: {
      canonicalResume: proposed, originalCanonicalResume: original, htmlPreview: '',
      warnings: ['Some proposed edits were left out to preserve job terms and claims supported by your resume.'], generatedDocumentId: 'draft',
      changes: [
        { section: 'summary', field: 'summary', proposed: proposed.basics.summary, reason: '', isNew: true },
        { section: 'skills', field: 'skills', original: 'SQL\nTypeScript', proposed: 'TypeScript\nSQL', reason: '', isNew: false },
        { section: 'experience', field: 'experience[2].highlights[1]', original: 'Validated records.', proposed: 'Verified records.', reason: '', isNew: false },
        { section: 'experience', field: 'experience[2].highlights[2]', original: 'Kept a changelog.', proposed: 'Maintained a changelog.', reason: '', isNew: false },
      ],
      stages: {
        keywordCoverage: { keywords: [{ keyword: 'Docker', source: null, draft: null }] },
        analyze: { fitScore: 70, missingKeywords: [], analysis: 'Snapshot of the initial draft.' },
      },
    },
  });
  const suggest = vi.spyOn(api, 'suggestResumeSectionEdit');
  const categorize = vi.spyOn(api, 'suggestResumeSkillCategories').mockResolvedValue({ skills: [
    { name: 'SQL', category: 'Data and Query Languages' }, { name: 'TypeScript', category: 'Programming Languages' },
  ] });
  const approve = vi.spyOn(api, 'approveGeneratedDocument').mockImplementation(async (id, canonicalResume) => ({
    id, ownerId: 'owner', jobId: 'job', originalResumeId: 'uploaded', status: 'approved', type: 'resume',
    createdAt: '', updatedAt: '', canonicalContent: canonicalResume ?? original,
  }));

  render(
    <MemoryRouter initialEntries={['/jobs/job/tailor?resume=uploaded']}>
      <Link to="/jobs">Switch to Jobs</Link>
      <Routes>
        <Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} />
        <Route path="/jobs" element={<Jobs />} />
      </Routes>
    </MemoryRouter>,
  );
  const generate = await screen.findByRole('button', { name: 'Generate Tailored Resume' });
  expect(await screen.findByText('Developer, Westline')).toBeTruthy();
  await waitFor(() => expect(generate.hasAttribute('disabled')).toBe(false));
  expect(screen.getByRole('heading', { name: 'Keywords by resume section' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Experience keyword suggestions' }).textContent).toContain('TypeScript');
  fireEvent.click(generate);
  await screen.findByText('Tailoring your resume…');
  fireEvent.click(screen.getByRole('link', { name: 'Switch to Jobs' }));
  expect(screen.queryByRole('heading', { name: 'Tailoring Your Resume' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Continue tailoring' }));
  await screen.findByText('Connection lost. Reconnecting…');
  fireEvent(window, new Event('online'));
  expect(launch).toHaveBeenCalledTimes(1);
  const overlay = (name: string) => within(screen.getByRole('region', { name }));
  const finalize = () => fireEvent.click(screen.getByRole('button', { name: /^Finalize section/ }));
  const editSection = () => fireEvent.click(screen.getByText('Edit section', { selector: 'summary' }));
  const approveButton = () => screen.queryByRole('button', { name: /^Approve (corrected )?resume$/ });
  const preview = () => screen.getByTitle('Live resume preview').getAttribute('srcdoc') ?? '';
  const previewDocument = () => new DOMParser().parseFromString(preview(), 'text/html');
  const previewText = () => previewDocument().body.textContent ?? '';
  const focus = () => previewDocument().querySelector('[data-resume-review-focus]');

  await screen.findByRole('region', { name: 'Contact details' });
  expect(focus()?.querySelector('h1')?.textContent).toBe('Morgan Chen');
  expect(screen.queryByRole('region', { name: 'Summary' })).toBeNull();
  expect(approveButton()).toBeNull();
  editSection();
  fireEvent.change(overlay('Contact details').getByLabelText('Name'), { target: { value: 'Morgan A. Chen' } });
  expect(previewText()).toContain('Morgan A. Chen');
  finalize();
  fireEvent.click(screen.getByRole('button', { name: 'Compare resumes' }));
  fireEvent.click(screen.getByRole('link', { name: 'Switch to Jobs' }));
  fireEvent.click(screen.getByRole('link', { name: 'Continue tailoring' }));
  expect(await screen.findByRole('heading', { name: 'Live Template Preview' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Section review' }));
  expect(screen.getByRole('region', { name: 'Summary' })).toBeTruthy();
  expect(previewText()).toContain('Morgan A. Chen');

  const summary = overlay('Summary');
  expect(previewText()).not.toContain('Developed dashboards.');
  fireEvent.click(summary.getByRole('button', { name: 'Use suggestion' }));
  expect(focus()?.querySelector('h2')?.textContent).toBe('Professional Summary');
  expect(previewDocument().querySelector('[data-resume-review-context] h2')?.textContent).toBe('Skills');
  fireEvent.click(summary.getByRole('button', { name: 'Keep original' }));
  expect(previewText()).not.toContain('Developed dashboards.');
  editSection();
  fireEvent.change(summary.getByLabelText('Professional summary'), { target: { value: 'Built internal dashboards.' } });
  suggest.mockResolvedValueOnce({ text: 'Developed internal dashboards.' });
  fireEvent.click(summary.getByRole('button', { name: 'Auto generate' }));
  await summary.findByRole('button', { name: 'Apply to resume' });
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    kind: 'summary', original: 'Built internal dashboards.', jdText: 'Build dashboards with TypeScript.',
  }), expect.anything());
  expect(previewText()).not.toContain('Developed internal dashboards.');
  fireEvent.click(summary.getByRole('button', { name: 'Minimize editor' }));
  expect(screen.queryByRole('region', { name: 'Summary' })).toBeNull();
  expect(focus()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Return to section review' }));
  fireEvent.click(overlay('Summary').getByRole('button', { name: 'Apply to resume' }));
  expect(focus()?.textContent).toContain('Developed internal dashboards.');
  finalize();

  const skills = overlay('Skills');
  fireEvent.click(skills.getByRole('button', { name: 'Minimize editor' }));
  expect(screen.queryByRole('region', { name: 'Skills' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Return to section review' }));
  fireEvent.click(skills.getByRole('button', { name: 'Auto categorize skills' }));
  const applyCategories = await skills.findByRole('button', { name: 'Apply categories' });
  expect(categorize).toHaveBeenCalledWith('draft', ['SQL', 'TypeScript'], expect.anything());
  expect(previewText()).not.toContain('Data and Query Languages');
  fireEvent.click(applyCategories);
  expect(previewText()).toContain('Data and Query Languages: SQL');
  expect(previewText()).toContain('Programming Languages: TypeScript');
  finalize();

  const experience = overlay('Experience');
  expect(focus()?.querySelector('h2')?.textContent).toBe('Work Experience');
  expect(previewText()).toContain('Developer, Northline');
  expect(previewText()).not.toContain('Developer at Northline');
  expect(experience.queryByText('Developed dashboards.')).toBeNull();
  fireEvent.click(experience.getByRole('button', { name: 'Next' }));
  fireEvent.click(experience.getByRole('button', { name: 'Use suggestion' }));

  suggest.mockResolvedValueOnce({ text: 'Prepared reports.' })
    .mockResolvedValueOnce({ text: 'Verified invoices.' })
    .mockResolvedValueOnce({ text: 'Validated audit records.' });
  fireEvent.click(experience.getByRole('button', { name: 'Auto generate' }));
  const point = await experience.findByText('Prepared reports.');
  expect(previewText()).not.toContain('Prepared reports.');
  editSection();
  const analyst = within(experience.getByText('Analyst, Southline', { selector: 'summary' }).closest('details')!);
  fireEvent.change(analyst.getByLabelText('Accomplishment bullets, one per line'), { target: { value: 'Reviewed supplier invoices.' } });
  const reviewer = within(experience.getByText('Reviewer, Eastline', { selector: 'summary' }).closest('details')!);
  expect(reviewer.getByLabelText<HTMLTextAreaElement>('Role context (optional)').value).toBe('Supported monthly audits.');
  expect(reviewer.getByLabelText<HTMLTextAreaElement>('Accomplishment bullets, one per line').value.match(/Validated records\./g)).toHaveLength(1);
  const outdated = experience.getByText('Verified invoices.').closest('li')!;
  expect(within(outdated).getByRole('button', { name: 'Apply to resume' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(within(point.closest('li')!).getByRole('button', { name: 'Apply to resume' }));
  expect(previewText()).toContain('Prepared reports.');
  expect(previewText()).toContain('Reviewed supplier invoices.');
  expect(previewText()).not.toContain('Validated audit records.');

  fireEvent.click(experience.getByText('Job keywords', { selector: 'summary' }));
  fireEvent.click(experience.getByRole('button', { name: 'Draft wording for Docker in Experience' }));
  suggest.mockRejectedValueOnce(new api.ResumeSectionSuggestionError('The selected field does not show Docker.', 422));
  fireEvent.click(experience.getByRole('button', { name: 'Suggest from my resume' }));
  await experience.findByRole('alert');
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({ evidence: expect.stringContaining('Prepared reports.'), keyword: 'Docker' }), expect.anything());
  const notes = 'used Docker run reporting service local';
  fireEvent.change(experience.getByLabelText('What did you actually do?'), { target: { value: notes } });
  const firstSuggestion = 'Ran the reporting service locally using Docker.';
  const nextSuggestion = 'Used Docker to run the reporting service locally.';
  suggest.mockResolvedValueOnce({ text: firstSuggestion }).mockResolvedValueOnce({ text: nextSuggestion });
  fireEvent.click(experience.getByRole('button', { name: 'Draft from my notes' }));
  await experience.findByRole('button', { name: 'Regenerate' });
  fireEvent.click(experience.getByRole('button', { name: 'Regenerate' }));
  await waitFor(() => expect(experience.getByLabelText<HTMLTextAreaElement>('Suggested wording').value).toBe(nextSuggestion));
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({ facts: notes, keyword: 'Docker', previousSuggestions: [firstSuggestion] }), expect.anything());
  fireEvent.click(experience.getByRole('button', { name: 'Add to draft' }));
  expect(previewText()).toContain(nextSuggestion);
  expect(previewText()).not.toContain(firstSuggestion);
  expect([...previewDocument().querySelectorAll('mark[data-resume-keyword]')].map(mark => mark.textContent)).toContain('Docker');
  expect(screen.getByText('1 of 1 detected terms covered')).toBeTruthy();

  fireEvent.click(experience.getByRole('button', { name: 'Draft wording for Docker in Experience' }));
  const picker = experience.getByLabelText<HTMLSelectElement>('Resume section');
  expect([...picker.options].every(option => option.value.startsWith('experience:'))).toBe(true);
  fireEvent.change(picker, { target: { value: 'experience:2:0' } });
  fireEvent.click(experience.getByRole('button', { name: 'Delete from draft' }));
  expect(previewText()).not.toContain('Validated records');
  expect(previewText()).toContain('Supported monthly audits.');
  expect(previewText()).toContain('Maintained a changelog.');
  finalize();

  const projects = overlay('Projects');
  expect(projects.getByRole('button', { name: 'Auto generate' }).hasAttribute('disabled')).toBe(true);
  editSection();
  fireEvent.click(projects.getByRole('button', { name: 'Add project' }));
  fireEvent.change(projects.getByLabelText('Project name'), { target: { value: 'Reporting Dashboard' } });
  fireEvent.change(projects.getByLabelText('Accomplishment bullets, one per line'), { target: { value: 'Designed a reporting dashboard.' } });
  fireEvent.change(projects.getByLabelText('Technologies, one per line'), { target: { value: 'TypeScript' } });
  const newPoint = 'Used TypeScript in the reporting dashboard.';
  suggest.mockClear();
  suggest.mockRejectedValueOnce(new api.ResumeSectionSuggestionError('No distinct wording for the first point.', 422))
    .mockResolvedValueOnce({ text: newPoint });
  fireEvent.click(projects.getByRole('button', { name: 'Auto generate' }));
  await projects.findByText(newPoint);
  expect(suggest).toHaveBeenCalledTimes(2);
  expect(suggest).toHaveBeenNthCalledWith(1, 'draft', expect.objectContaining({ original: 'Designed a reporting dashboard.' }), expect.anything());
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    kind: 'bullet', original: '', evidence: 'TypeScript', existingWording: '- Designed a reporting dashboard.',
  }), expect.anything());
  expect(previewText()).not.toContain(newPoint);
  fireEvent.click(projects.getByRole('button', { name: 'Apply to resume' }));
  expect(focus()?.textContent).toContain(newPoint);
  expect(focus()?.textContent).toContain('Designed a reporting dashboard.');
  finalize();

  expect(overlay('Education').getByRole('button', { name: 'Auto generate' }).hasAttribute('disabled')).toBe(true);
  expect(overlay('Education').queryByRole('list', { name: 'Schools and colleges' })).toBeNull();
  expect(focus()?.querySelectorAll('h3')).toHaveLength(1);
  expect(focus()?.querySelector('h3')?.textContent).toBe(original.education[0].degree);
  expect(focus()?.querySelector('p')?.textContent).toBe(original.education[0].institution);
  editSection();
  expect(overlay('Education').getAllByLabelText('School or college name')).toHaveLength(1);
  finalize();
  expect(focus()?.querySelector('h2')?.textContent).toBe('Languages');
  expect(approveButton()).toBeNull();
  expect(approve).not.toHaveBeenCalled();
  finalize();
  expect(focus()).toBeNull();
  expect(screen.getByText('7 of 7 sections finalized')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen Summary' }));
  expect(approveButton()).toBeNull();
  finalize();

  fireEvent.click(screen.getByRole('button', { name: 'Approve corrected resume' }));
  await screen.findByTitle('Approved resume');
  const approvedHtml = screen.getByTitle('Approved resume').getAttribute('srcdoc');
  expect(approvedHtml).not.toContain('data-resume-');
  expect(approvedHtml).not.toContain('Validated records');
  fireEvent.click(screen.getByText('Compare with original or revision', { selector: 'summary' }));
  await screen.findByRole('link', { name: 'Download resume.docx' });
  expect(screen.getByTitle('Original resume text').getAttribute('srcdoc')).toContain('Checked invoices.');
  expect(originalFile).toHaveBeenCalledWith('uploaded', 'preview');
  expect(approve).toHaveBeenCalledWith('draft', expect.objectContaining({
    basics: expect.objectContaining({ summary: 'Developed internal dashboards.' }),
    languages: original.languages,
    skills: [{ name: 'SQL', category: 'Data and Query Languages' }, { name: 'TypeScript', category: 'Programming Languages' }],
    education: [{ institution: original.education[0].institution, degree: 'Diploma in Data Analysis', fieldOfStudy: undefined, highlights: [] }],
    experience: [
      expect.objectContaining({ company: 'Northline', highlights: ['Prepared reports.', nextSuggestion] }),
      expect.objectContaining({ company: 'Southline', highlights: ['Reviewed supplier invoices.'] }),
      expect.objectContaining({ company: 'Eastline', description: 'Supported monthly audits.', highlights: ['Maintained a changelog.'] }),
    ],
    projects: [expect.objectContaining({ name: 'Reporting Dashboard', highlights: ['Designed a reporting dashboard.', newPoint] })],
  }), [{ field: 'basics.name', before: 'Morgan Chen', after: 'Morgan A. Chen' }]);
});
