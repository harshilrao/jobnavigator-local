import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';
import { ResumeTailorPage } from '@/pages/ResumeTailor';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('opens the tailored draft, supports direct edits in any order and approves the reviewed content', async () => {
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
  vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
  vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
  vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
  vi.spyOn(api, 'getTailorResult').mockResolvedValue({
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
      <Routes><Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} /></Routes>
    </MemoryRouter>,
  );
  const generate = await screen.findByRole('button', { name: 'Open resume editor' });
  expect(await screen.findByText('Developer, Westline')).toBeTruthy();
  await waitFor(() => expect(generate.hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByText('Explore job keywords'));
  expect(screen.getByRole('heading', { name: 'Keywords by resume section' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Work Experience keyword suggestions' }).textContent).toContain('TypeScript');
  fireEvent.click(generate);
  expect(screen.queryByText('Auto detect errors')).toBeNull();
  const overlay = (name: string) => within(screen.getByRole('region', { name }));
  const jump = (value: string) => fireEvent.change(screen.getByLabelText('Edit section'), { target: { value } });
  const highlight = () => fireEvent.click(screen.getByLabelText('Highlight edits and keywords'));
  const finish = () => fireEvent.click(screen.getByRole('button', { name: 'Review & finish' }));
  const approveButton = () => screen.queryByRole('button', { name: /^Approve (corrected )?resume$/ });
  const preview = () => screen.getByTitle('Live resume preview').getAttribute('srcdoc') ?? '';
  const previewDocument = () => new DOMParser().parseFromString(preview(), 'text/html');
  const previewText = () => previewDocument().body.textContent ?? '';
  const focus = () => previewDocument().querySelector('[data-resume-review-focus]');

  await screen.findByRole('region', { name: 'Summary' });
  expect(previewText()).toContain('Developed dashboards.');
  expect(previewText()).toContain('Maintained a changelog.');
  expect(previewText()).toContain('Checked invoices.');
  expect(focus()).toBeNull();
  finish();
  expect(approveButton()).toBeTruthy();
  expect(screen.getByText(/Add an email or phone/)).toBeTruthy();
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  jump('contact');
  highlight();
  expect(focus()?.querySelector('h1')?.textContent).toBe('Morgan Chen');
  fireEvent.change(overlay('Contact details').getByLabelText('Name'), { target: { value: 'Morgan A. Chen' } });
  expect(previewText()).toContain('Morgan A. Chen');
  jump('summary');
  const summary = overlay('Summary');
  fireEvent.click(summary.getByText(/Original and suggested wording/));
  expect(summary.getByRole('button', { name: 'Use suggestion' }).hasAttribute('disabled')).toBe(true);
  expect(focus()?.querySelector('h2')?.textContent).toBe('Professional Summary');
  expect(previewDocument().querySelector('[data-resume-review-context] h2')?.textContent).toBe('Skills');
  fireEvent.click(summary.getByRole('button', { name: 'Keep original' }));
  expect(previewText()).not.toContain('Developed dashboards.');
  fireEvent.change(summary.getByLabelText('Professional summary'), { target: { value: 'Morgan A. Chen built internal dashboards.' } });
  jump('contact');
  const contact = overlay('Contact details');
  for (const value of ['', 'M', 'Morgan B. Chen']) fireEvent.change(contact.getByLabelText('Name'), { target: { value } });
  fireEvent.change(contact.getByLabelText('Professional headline'), { target: { value: 'Web Developer' } });
  fireEvent.change(contact.getByLabelText('Location'), { target: { value: 'Hamilton, ON' } });
  expect(previewText()).toContain('Morgan B. Chen built internal dashboards.');
  expect(suggest).not.toHaveBeenCalled();
  jump('summary');
  expect(overlay('Summary').getByDisplayValue('Morgan B. Chen built internal dashboards.')).toBeTruthy();
  const editedSummary = overlay('Summary');
  suggest.mockResolvedValueOnce({ text: 'Developed useful internal dashboards.', notice: 'Review this draft.' });
  fireEvent.click(editedSummary.getByRole('button', { name: 'Suggest a summary' }));
  await editedSummary.findByRole('button', { name: 'Apply to resume' });
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    kind: 'summary', targetTitle: 'Developer', original: 'Morgan B. Chen built internal dashboards.', evidence: expect.stringContaining('Checked invoices.'), jdText: 'Build dashboards with TypeScript.',
  }), expect.anything());
  expect(suggest.mock.calls[0][1].evidence).toContain('Current professional headline: Web Developer');
  expect(suggest.mock.calls[0][1].evidence).toContain('Current location: Hamilton, ON');
  expect(editedSummary.getByText('Review this draft.')).toBeTruthy();
  fireEvent.change(editedSummary.getByLabelText('Suggested summary'), { target: { value: 'Developed internal dashboards.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
  expect(screen.queryByRole('region', { name: 'Summary' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(overlay('Summary').getByDisplayValue('Developed internal dashboards.')).toBeTruthy();
  expect(editedSummary.queryByText('Review this draft.')).toBeNull();
  expect(previewText()).not.toContain('Developed internal dashboards.');
  fireEvent.click(overlay('Summary').getByRole('button', { name: 'Apply to resume' }));
  expect(focus()?.textContent).toContain('Developed internal dashboards.');
  jump('skills');
  const skills = overlay('Skills');
  fireEvent.click(skills.getByRole('button', { name: 'Auto categorize skills' }));
  const applyCategories = await skills.findByRole('button', { name: 'Apply categories' });
  expect(categorize).toHaveBeenCalledWith('draft', ['TypeScript', 'SQL'], expect.anything(), expect.any(Array), 'Build dashboards with TypeScript.');
  expect(previewText()).not.toContain('Data and Query Languages');
  fireEvent.click(applyCategories);
  expect(previewText()).toContain('Data and Query Languages: SQL');
  expect(previewText()).toContain('Programming Languages: TypeScript');
  jump('experience');

  const experience = overlay('Experience');
  expect(focus()?.querySelector('h2')?.textContent).toBe('Work Experience');
  expect(previewText()).toContain('Developer, Northline');
  expect(previewText()).not.toContain('Developer at Northline');
  expect(experience.queryByText('Developed dashboards.')).toBeNull();
  expect(experience.queryByText('Suggest from JD')).toBeNull();
  expect(experience.queryByText('Suggest bullet points')).toBeNull();
  expect(experience.queryByText('Job keywords')).toBeNull();
  const wording = () => experience.getByLabelText<HTMLTextAreaElement>('Bullet wording');
  const choose = (label: string, value: string) => fireEvent.change(experience.getByLabelText(label), { target: { value } });
  const click = (name: string) => fireEvent.click(experience.getByRole('button', { name }));
  const expectText = (value: string) => waitFor(() => expect(wording().value).toBe(value));
  expect(experience.getByRole('button', { name: 'Humanize' }).hasAttribute('disabled')).toBe(true);
  suggest.mockClear();
  choose('Bullet to edit', '0');
  expect(wording().value).toBe('Built reports.');
  suggest.mockResolvedValueOnce({ text: 'Prepared reports.' });
  click('Humanize');
  await expectText('Prepared reports.');
  expect(previewText()).not.toContain('Prepared reports.');
  click('Apply bullet');
  expect(previewText()).toContain('Prepared reports.');

  const generated = 'Built dashboards with TypeScript for the service team.';
  suggest.mockResolvedValueOnce({ text: generated });
  click('Generate');
  await expectText(generated);
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    keyword: 'TypeScript', experienceAction: 'generate',
  }), expect.anything());
  const firstSuggestion = 'Ran the reporting service locally using Docker.';
  const nextSuggestion = 'Used Docker to run the reporting service locally.';
  suggest.mockResolvedValueOnce({ text: firstSuggestion });
  click('Docker');
  await expectText(firstSuggestion);
  expect(suggest).toHaveBeenCalledTimes(3);
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    experienceAction: 'generate', keyword: 'Docker', original: '', facts: '', role: 'Developer, Northline',
  }), expect.anything());
  const revised = 'Set up Docker containers to run the reporting service locally.';
  suggest.mockReset().mockResolvedValueOnce({ text: revised }).mockResolvedValueOnce({ text: nextSuggestion });
  click('Regenerate');
  await expectText(revised);
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    experienceAction: 'generate', keyword: 'Docker', previousSuggestions: [firstSuggestion],
  }), expect.anything());
  click('Humanize');
  await expectText(nextSuggestion);
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    experienceAction: 'humanize', original: revised, keyword: 'Docker',
  }), expect.anything());
  expect(previewText()).not.toContain(nextSuggestion);
  click('Apply bullet');
  expect(previewText()).toContain(nextSuggestion);
  expect(previewText()).not.toContain(firstSuggestion);
  expect(experience.queryByRole('button', { name: 'Docker' })).toBeNull();
  expect([...previewDocument().querySelectorAll('mark[data-resume-keyword]')].map(mark => mark.textContent)).toContain('Docker');

  choose('Role', '1');
  choose('Bullet to edit', '0');
  choose('Bullet wording', 'supplier invoices review');
  suggest.mockRejectedValueOnce(new Error('Model unavailable')).mockResolvedValueOnce({ text: 'Reviewed supplier invoices.' });
  click('Generate');
  await experience.findByRole('alert');
  expect(wording().value).toBe('supplier invoices review');
  click('Generate');
  await expectText('Reviewed supplier invoices.');
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    original: 'supplier invoices review', role: 'Analyst, Southline', experienceAction: 'generate',
  }), expect.anything());
  click('Apply bullet');
  expect(previewText()).toContain('Reviewed supplier invoices.');
  expect(previewText()).toContain('Prepared reports.');

  choose('Role', '2');
  expect(experience.getByLabelText<HTMLTextAreaElement>('Role context (optional)').value).toBe('Supported monthly audits.');
  choose('Bullet to edit', '0');
  choose('Bullet wording', '');
  vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
  click('Remove bullet');
  expect(previewText()).not.toContain('Validated records');
  expect(previewText()).toContain('Supported monthly audits.');
  expect(previewText()).toContain('Maintained a changelog.');
  jump('projects');

  const projects = overlay('Projects');
  expect(projects.getByRole('button', { name: 'Generate' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(projects.getByRole('button', { name: 'Add project' }));
  fireEvent.change(projects.getByLabelText('Project name'), { target: { value: 'Reporting Dashboard' } });
  fireEvent.change(projects.getByLabelText('Accomplishment bullets, one per line'), { target: { value: 'Designed a reporting dashboard.' } });
  fireEvent.change(projects.getByLabelText('Technologies, one per line'), { target: { value: 'TypeScript' } });
  const newPoint = 'Used TypeScript in the reporting dashboard.';
  suggest.mockClear();
  suggest.mockResolvedValueOnce({ text: newPoint });
  fireEvent.click(projects.getByRole('button', { name: 'TypeScript' }));
  await projects.findByDisplayValue(newPoint);
  expect(suggest).toHaveBeenCalledTimes(1);
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    kind: 'bullet', original: '', writingSection: 'projects', experienceAction: 'generate',
    keyword: 'TypeScript', existingWording: '- Designed a reporting dashboard.',
  }), expect.anything());
  expect(previewText()).not.toContain(newPoint);
  fireEvent.click(projects.getByRole('button', { name: 'Apply to resume' }));
  expect(focus()?.textContent).toContain(newPoint);
  expect(focus()?.textContent).toContain('Designed a reporting dashboard.');
  jump('education');

  const education = overlay('Education');
  suggest.mockResolvedValueOnce({ text: 'Used Docker for coursework.' });
  fireEvent.click(screen.getByText('Check keyword coverage'));
  fireEvent.click(screen.getByRole('button', { name: 'Generate with Docker' }));
  await education.findByDisplayValue('Used Docker for coursework.');
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    keyword: 'Docker', writingSection: 'education', experienceAction: 'generate',
  }), expect.anything());
  expect(previewText()).not.toContain('Used Docker for coursework.');
  expect(overlay('Education').queryByRole('list', { name: 'Schools and colleges' })).toBeNull();
  expect(focus()?.querySelectorAll('h3')).toHaveLength(1);
  expect(focus()?.querySelector('h3')?.textContent).toBe(original.education[0].degree);
  expect(focus()?.querySelector('p')?.textContent).toBe(original.education[0].institution);
  expect(overlay('Education').getAllByLabelText('School or college name')).toHaveLength(1);
  jump('languages');
  expect(focus()?.querySelector('h2')?.textContent).toBe('Languages');
  finish();
  expect(screen.getByTitle('Final resume preview').getAttribute('srcdoc')).not.toContain('data-resume-');
  expect(approve).not.toHaveBeenCalled();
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
    basics: expect.objectContaining({ name: 'Morgan B. Chen', location: 'Hamilton, ON', headline: 'Web Developer', summary: 'Developed internal dashboards.' }),
    languages: original.languages,
    skills: [{ name: 'TypeScript', category: 'Programming Languages' }, { name: 'SQL', category: 'Data and Query Languages' }],
    education: [{ institution: original.education[0].institution, degree: 'Diploma in Data Analysis', fieldOfStudy: undefined, highlights: [] }],
    experience: [
      expect.objectContaining({ company: 'Northline', highlights: ['Prepared reports.', nextSuggestion] }),
      expect.objectContaining({ company: 'Southline', highlights: ['Reviewed supplier invoices.'] }),
      expect.objectContaining({ company: 'Eastline', description: 'Supported monthly audits.', highlights: ['Maintained a changelog.'] }),
    ],
    projects: [expect.objectContaining({ name: 'Reporting Dashboard', highlights: ['Designed a reporting dashboard.', newPoint] })],
  }), [{ field: 'basics.name', before: 'Morgan Chen', after: 'Morgan B. Chen' }]);
});

it('generates from a keyword, humanizes edits, and protects newer draft changes', async () => {
  const { ResumeAutoSuggestions } = await import('@/components/ResumeAutoSuggestions');
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan' }, projects: [], experience: [], skills: [], education: [], languages: [], certifications: [],
  };
  const suggest = vi.spyOn(api, 'suggestResumeSectionEdit').mockResolvedValue({ text: 'Built a dashboard with JavaScript.' });
  const onApply = vi.fn();
  const props = { draft, keywordAction: null, documentId: 'draft', jdText: 'JavaScript', jobTerms: ['JavaScript'], disabled: false, onApply };
  const { rerender } = render(<ResumeAutoSuggestions {...props} section="summary" />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('JavaScript');
  expect(suggest).toHaveBeenCalledWith('draft', expect.objectContaining({ keyword: 'JavaScript', kind: 'summary' }), expect.anything());
  fireEvent.change(await screen.findByLabelText('Suggested summary'), { target: { value: 'JavaScript dashboard edits' } });
  click('Humanize');
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    original: 'JavaScript dashboard edits', experienceAction: 'humanize',
  }), expect.anything());
  await screen.findByDisplayValue('Built a dashboard with JavaScript.');
  rerender(<ResumeAutoSuggestions {...props} section="summary" draft={{ ...draft, basics: { name: 'Morgan', summary: 'Newer edits.' } }} />);
  expect(screen.queryByText('Apply to resume')).toBeNull();
  expect(onApply).not.toHaveBeenCalled();
  vi.spyOn(api, 'suggestResumeSkillCategories').mockResolvedValue({ skills: [{ name: 'JavaScript', category: 'Scripting' }] });
  rerender(<ResumeAutoSuggestions key="skills" {...props} section="skills" />);
  click('JavaScript');
  await waitFor(() => expect(onApply).toHaveBeenCalledTimes(2));
  const added = onApply.mock.calls[0][0](draft).draft;
  expect(onApply.mock.calls[1][0](added).draft.skills).toEqual([{ name: 'JavaScript', category: 'Scripting' }]);
  const replaced = { ...draft, skills: [{ name: 'JavaScript', category: 'User group' }] };
  expect(onApply.mock.calls[1][0](replaced).draft).toBe(replaced);
});

it('selects multiple terms before generation and adds separate skill names only after approval', async () => {
  const { ResumeAutoSuggestions } = await import('@/components/ResumeAutoSuggestions');
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan' }, projects: [], experience: [], skills: [], education: [], languages: [], certifications: [],
  };
  const suggest = vi.spyOn(api, 'suggestResumeSectionEdit').mockResolvedValue({ text: 'Built storefronts with HTML and CSS.' });
  const onApply = vi.fn();
  render(<ResumeAutoSuggestions draft={draft} keywordAction={null} section="skills" documentId="draft"
    jdText="Interface design: HTML, CSS" jobTerms={['HTML', 'CSS']} disabled={false} onApply={onApply} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByLabelText('Select multiple keywords'));
  click('HTML');
  click('CSS');
  expect(suggest).not.toHaveBeenCalled();
  click('Generate example');
  await screen.findByLabelText('Example sentence');
  click('Humanize');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add skills' }).closest('fieldset')?.disabled).toBe(false));
  expect(suggest).toHaveBeenCalledTimes(2);
  for (const [, input] of suggest.mock.calls) expect(input.selectedKeywords).toEqual(['HTML', 'CSS']);
  expect(onApply).not.toHaveBeenCalled();
  click('Add skills');
  expect(onApply.mock.calls[0][0](draft).draft.skills).toEqual([{ name: 'HTML', category: 'Interface design' }, { name: 'CSS', category: 'Interface design' }]);
});

it('adds AJAX directly to the existing Front-End group, coverage and preview, hiding stale category results', async () => {
  const { ResumeAutoSuggestions } = await import('@/components/ResumeAutoSuggestions');
  const { ResumeSkillCategorization } = await import('@/components/ResumeSkillCategorization');
  const { ResumeKeywordGuide } = await import('@/components/ResumeKeywordGuide');
  const { renderDocumentTemplate } = await import('@jobnavigator/shared');
  const suggest = vi.spyOn(api, 'suggestResumeSectionEdit');
  vi.spyOn(api, 'suggestResumeSkillCategories').mockResolvedValue({ skills: [{ name: 'HTML', category: 'Web' }] });
  function Skills() {
    const [draft, setDraft] = useState<api.CanonicalResume>({
      basics: { name: 'Morgan' }, projects: [], experience: [], education: [], languages: [], certifications: [],
      skills: [{ name: 'HTML', category: 'Front-End' }],
    });
    const props = { draft, documentId: 'draft', disabled: false,
      onApply: (update: (value: api.CanonicalResume) => { draft: api.CanonicalResume }) => setDraft(value => update(value).draft) };
    const terms = ['HTML', 'AJAX', 'MySQL'];
    return <>
      <ResumeSkillCategorization {...props} />
      <ResumeAutoSuggestions {...props} keywordAction={null} section="skills" jdText="Storefront: HTML, AJAX" jobTerms={terms} />
      <ResumeKeywordGuide keywords={terms} draft={draft} />
      <output>{renderDocumentTemplate('{{#each skillGroups}}{{category}}: {{join names ", "}}{{/each}}', '', { ...draft })}</output>
    </>;
  }
  render(<Skills />);
  fireEvent.click(screen.getByRole('button', { name: 'Auto categorize skills' }));
  await screen.findByRole('button', { name: 'Apply categories' });
  const list = (name: string) => screen.getByRole('list', { name: 'Technical Skills ' + name }).textContent;
  expect(list('missing')).toContain('AJAX');
  fireEvent.click(screen.getByRole('button', { name: 'AJAX' }));
  expect(suggest).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Apply categories' })).toBeNull();
  expect(list('missing')).toBe('MySQL');
  expect(list('covered')).toContain('AJAX');
  expect(screen.getByText('Front-End').nextElementSibling?.textContent).toBe('HTML, AJAX');
  expect(document.querySelector('output')?.textContent).toContain('Front-End: HTML, AJAX');
});

it('keeps an unfamiliar skill in the draft when the model is offline', async () => {
  const { ResumeAutoSuggestions } = await import('@/components/ResumeAutoSuggestions');
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan' }, projects: [], experience: [], skills: [], education: [], languages: [], certifications: [],
  };
  vi.spyOn(api, 'suggestResumeSkillCategories').mockRejectedValue(new Error('offline'));
  const onApply = vi.fn();
  render(<ResumeAutoSuggestions draft={draft} keywordAction={null} section="skills" documentId="draft"
    jdText="Tools: NebulaKit" jobTerms={[]} disabled={false} onApply={onApply} />);
  fireEvent.click(screen.getByRole('button', { name: 'NebulaKit' }));
  await screen.findByText(/retry grouping/);
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply.mock.calls[0][0](draft).draft.skills).toEqual([{ name: 'NebulaKit' }]);
});

it('shows live checks only for Auto Tailor and routes final findings to the editor without another generation', async () => {
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan', summary: 'Built dashboards.' }, experience: [], projects: [],
    skills: [], education: [], certifications: [], languages: [],
  };
  const template = { id: 'template', ownerId: 'owner', name: 'Standard', isDefault: true, isSystem: true,
    createdAt: '', updatedAt: '', htmlTemplate: '<main>{{basics.name}}</main>', cssTemplate: '' };
  const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'job', title: 'Developer', companyName: 'Westline', description: 'Build dashboards with TypeScript.' } as api.JobView);
  vi.spyOn(api, 'getDocuments').mockResolvedValue([{
    id: 'uploaded', ownerId: 'owner', originalFilename: 'resume.docx', mimeType: wordType,
    documentType: 'resume', textExtractionStatus: 'complete', size: 100, checksum: '', createdAt: '',
  }]);
  vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
  vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
  vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
  vi.spyOn(api, 'getTailorResult').mockResolvedValueOnce({
    status: 'running', runId: 'run', watch: { checked: ['Technical skills'], findings: [], excerpt: 'New skill group' },
  }).mockResolvedValue({ status: 'completed', runId: 'run', result: {
    canonicalResume: draft, originalCanonicalResume: draft, htmlPreview: '', warnings: [], generatedDocumentId: 'draft', changes: [],
  } });
  render(
    <MemoryRouter initialEntries={['/jobs/job/tailor?resume=uploaded']}>
      <Routes><Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} /></Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'AI Auto Tailor' }));
  expect(await screen.findByText(/New skill group/)).toBeTruthy();
  const scan = await screen.findByRole('button', { name: 'Auto detect errors' }, { timeout: 3000 });
  fireEvent.click(scan);
  expect(screen.getByText(/Add an email address/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Contact details' }));
  expect(screen.getByRole('region', { name: 'Contact details' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'm@example.com' } });
  fireEvent.click(scan);
  expect(screen.queryByText(/Add an email address/)).toBeNull();
  expect(api.tailorResumeAsync).toHaveBeenCalledTimes(1);
});

it('starts Autopilot from the current editor, follows the saved result and restores it after manual edits', async () => {
  const original: api.CanonicalResume = {
    basics: { name: 'Morgan', email: 'm@example.com', summary: 'Built dashboards.' },
    experience: [], projects: [], skills: [{ name: 'SQL' }], education: [], certifications: [], languages: [],
  };
  const template = { id: 'layout', ownerId: 'owner', name: 'Standard', isDefault: true, isSystem: true,
    createdAt: '', updatedAt: '', htmlTemplate: '<main>{{basics.summary}}</main>', cssTemplate: '' };
  vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'pilot', title: 'Developer', description: 'Required: SQL' } as api.JobView);
  vi.spyOn(api, 'getDocuments').mockResolvedValue([{
    id: 'file', ownerId: 'owner', originalFilename: 'resume.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    documentType: 'resume', textExtractionStatus: 'complete', size: 100, checksum: '', createdAt: '',
  }]);
  vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
  vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
  vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
  vi.spyOn(api, 'getTailorResult').mockResolvedValue({ status: 'completed', runId: 'run', result: {
    canonicalResume: original, originalCanonicalResume: original, htmlPreview: '', warnings: [], generatedDocumentId: 'pilot-doc', changes: [],
  } });
  const starting = { ...original, basics: { ...original.basics, summary: 'Built sales dashboards.' } };
  const snapshot: api.AutopilotSnapshot = {
    jobId: 'pilot', generatedDocumentId: 'pilot-doc', templateId: 'layout',
    canonicalResume: starting, originalCanonicalResume: original,
    progress: { id: 'run', status: 'running', score: 65, initialScore: 65, terms: ['SQL'], focus: ['SQL'],
      section: 'summary', history: [], message: 'Optimizing your summary…',
      activity: [{ at: new Date().toISOString(), kind: 'queued', message: 'Queued a rewrite.' }] },
  };
  const activity = [...snapshot.progress.activity!,
    { at: new Date().toISOString(), kind: 'request' as const, round: 1, message: 'Looking for SQL in the summary.' }];
  const finished: api.AutopilotSnapshot = {
    ...snapshot, canonicalResume: { ...starting, basics: { ...starting.basics, summary: 'Built SQL sales dashboards.' } },
    progress: { ...snapshot.progress, status: 'target', score: 82, message: 'Best draft saved.',
      activity: [...activity,
        { at: new Date().toISOString(), kind: 'accepted', round: 1, message: 'Summary · 65% → 82%.' },
        { at: new Date().toISOString(), kind: 'scan', message: 'Final checks · 0 errors · 1 review suggestion.' },
        { at: new Date().toISOString(), kind: 'finished', message: 'Final match 82% · Target met.' }],
      history: [{ section: 'summary', score: 82, edits: 1 }] },
  };
  let polls = 0;
  const pilot = vi.spyOn(api, 'resumeAutopilot').mockImplementation(async (_id, command) => {
    if (!command && !polls++) return { ...snapshot, progress: { ...snapshot.progress, activity } };
    if (!command) return finished;
    if (command.action === 'pause') return { ...snapshot, progress: { ...snapshot.progress, status: 'paused' } };
    return snapshot;
  });
  const view = <MemoryRouter initialEntries={['/jobs/pilot/tailor?resume=file']}>
    <Routes><Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} /></Routes>
  </MemoryRouter>;
  const mounted = render(view);
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
  await click('Open resume editor');
  const summary = await screen.findByLabelText('Professional summary');
  fireEvent.change(summary, { target: { value: starting.basics.summary } });
  await click('Start Autopilot');
  await screen.findByText('Optimizing your summary…');
  expect(pilot).toHaveBeenCalledWith('pilot-doc', expect.objectContaining({
    action: 'start', draft: expect.objectContaining({ basics: expect.objectContaining({ summary: starting.basics.summary }) }),
  }));
  expect(screen.getByLabelText('Edit section').hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Review & finish' }).hasAttribute('disabled')).toBe(true);
  await click('Pause');
  await click('Resume Autopilot');
  await screen.findByText(/Waiting for Ollama/, {}, { timeout: 2500 });
  expect(screen.getByText('Looking for SQL in the summary.')).toBeTruthy();
  await screen.findByText('Best draft saved.', {}, { timeout: 3500 });
  expect(screen.queryByText(/Waiting for Ollama/)).toBeNull();
  expect(screen.getByText(/No automatic edits are running/)).toBeTruthy();
  expect(screen.getByText('Summary · 65% → 82%.')).toBeTruthy();
  await click('Show all (5)');
  expect(screen.getByText('Queued a rewrite.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Download log' })).toBeTruthy();
  expect(screen.getByTitle('Live resume preview').getAttribute('srcdoc')).toContain('SQL');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('82');
  fireEvent.change(screen.getByLabelText('Professional summary'), { target: { value: 'Temporary manual change.' } });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await click('Restore best version');
  expect(screen.getByDisplayValue('Built SQL sales dashboards.')).toBeTruthy();
  mounted.unmount();
  render(view);
  await click('Reopen Autopilot draft');
  expect(await screen.findByDisplayValue('Built SQL sales dashboards.')).toBeTruthy();
  expect(screen.getByText('Final match 82% · Target met.')).toBeTruthy();
  expect(api.tailorResumeAsync).toHaveBeenCalledTimes(1);
  localStorage.removeItem(['resume-autopilot', api.getCurrentUser()?.id, 'pilot'].join(':'));
}, 10000);

it('starts with no uploads and lets the applicant confirm skills and add the first role', async () => {
  const draft: api.CanonicalResume = {
    basics: { name: '', summary: 'Targeting the designer role.' }, experience: [], projects: [],
    skills: [], education: [], certifications: [], languages: [],
  };
  const template = { id: 'template', ownerId: 'owner', name: 'Standard', isDefault: true, isSystem: true,
    createdAt: '', updatedAt: '', htmlTemplate: '<main>{{basics.summary}}</main>', cssTemplate: '' };
  vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'job', title: 'Designer', description: 'Tools: GeoLoom' } as api.JobView);
  vi.spyOn(api, 'getDocuments').mockResolvedValue([]);
  vi.spyOn(api, 'listResumeTemplates').mockResolvedValue([template]);
  vi.spyOn(api, 'getResumeTemplate').mockResolvedValue(template);
  vi.spyOn(api, 'tailorResumeAsync').mockResolvedValue({ runId: 'run', deduplicated: false });
  vi.spyOn(api, 'getTailorResult').mockResolvedValue({ status: 'completed', runId: 'run', result: {
    canonicalResume: draft, originalCanonicalResume: draft, htmlPreview: '', warnings: [], generatedDocumentId: 'draft', changes: [],
    suggestedJobSkills: [{ name: 'GeoLoom', category: 'Mapping' }],
  } });
  render(<MemoryRouter initialEntries={['/jobs/job/tailor']}>
    <Routes><Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} /></Routes>
  </MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'AI Auto Tailor' }));
  const skill = await screen.findByRole('button', { name: 'GeoLoom' });
  expect(api.tailorResumeAsync).toHaveBeenCalledWith(expect.objectContaining({ baseResumeId: 'persona', autoTailor: true }));
  expect(skill.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(skill);
  expect(skill.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Work experience' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add work experience' }));
  fireEvent.change(screen.getByLabelText('Employer'), { target: { value: 'Northline' } });
  expect((screen.getByLabelText('Employer') as HTMLInputElement).value).toBe('Northline');
  fireEvent.click(screen.getByRole('button', { name: 'Add work experience' }));
  expect((screen.getByLabelText('Employer') as HTMLInputElement).value).toBe('');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'Remove role' }));
  expect((screen.getByLabelText('Employer') as HTMLInputElement).value).toBe('Northline');
});

it('checks the selection used for a suggestion and keeps it for the applied draft', async () => {
  const { ResumeAutoSuggestions } = await import('@/components/ResumeAutoSuggestions');
  const { AutoResumeWatcher } = await import('@/components/AutoResumeWatcher');
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan', summary: 'Built reports using GeoLoom.' }, projects: [], experience: [],
    skills: [], education: [], languages: [], certifications: [],
  };
  const terms = ['GeoLoom', 'FluxMap', 'ArborFlow'];
  const onApply = vi.fn();
  vi.spyOn(api, 'suggestResumeSectionEdit').mockResolvedValue({ text: 'I used FluxMap.' });
  const view = render(<ResumeAutoSuggestions watchSummary draft={draft} section="summary" documentId="draft"
    jdText="Tools: GeoLoom, FluxMap, ArborFlow" jobTerms={terms} disabled={false} onApply={onApply} keywordAction={null} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByLabelText('Select multiple keywords'));
  click('FluxMap');
  click('ArborFlow');
  click('Suggest a summary');
  const issues = await screen.findByLabelText('Summary watcher');
  expect(issues.textContent).toContain('Missing selected terms — ArborFlow');
  expect(screen.getByText("1 of 2 selected keywords in this suggestion")).toBeTruthy();
  expect(issues.textContent).toContain('previous summary — GeoLoom');
  fireEvent.change(screen.getByLabelText('Suggested summary'), { target: { value: 'Built maps using GeoLoom and FluxMap.' } });
  expect(issues.textContent).not.toContain('previous summary');
  click('Apply to resume');
  const applied = onApply.mock.calls[0][0](draft);
  view.rerender(<AutoResumeWatcher draft={applied.draft} terms={terms} context={applied.summaryContext} edit={vi.fn()} />);
  click('Auto detect errors');
  expect(screen.getByText(/Missing selected terms — ArborFlow/)).toBeTruthy();
  view.rerender(<AutoResumeWatcher draft={{ ...draft, basics: { name: 'Morgan', summary: 'Mapped areas using GeoLoom, ArborFlow and FluxMap.' } }}
    terms={terms} context={applied.summaryContext} edit={vi.fn()} />);
  expect(screen.queryByText(/Missing selected terms/)).toBeNull();
});

it('updates the job match estimate when the applicant edits the draft without calling AI', async () => {
  const { AutoResumeWatcher } = await import('@/components/AutoResumeWatcher');
  const draft: api.CanonicalResume = {
    basics: { name: 'Morgan', email: 'm@example.com', summary: 'Built websites with HTML.' },
    experience: [], projects: [], skills: [], education: [], certifications: [], languages: [],
  };
  const props = { description: 'Required: HTML', terms: ['HTML'], edit: vi.fn() };
  const { rerender } = render(<AutoResumeWatcher {...props} draft={draft} />);
  expect(screen.getByText(/points below target/)).toBeTruthy();
  rerender(<AutoResumeWatcher {...props} draft={{ ...draft, projects: [
    { name: 'Portal', description: 'Built a registration form with HTML.', highlights: [], technologies: [] },
  ] }} />);
  expect(screen.getByText(/100% · Target met/)).toBeTruthy();
});
