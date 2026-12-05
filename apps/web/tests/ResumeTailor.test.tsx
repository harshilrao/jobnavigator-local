import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';
import { ResumeTailorPage } from '@/pages/ResumeTailor';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('previews review decisions and manual edits, then saves only the reviewed content on approval', async () => {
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
    projects: [], skills: [{ name: 'SQL' }, { name: 'TypeScript' }], education: [], certifications: [], languages: [{ language: 'English', proficiency: 'fluent' }],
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
      '{{#if basics.summary}}<h2>Professional Summary</h2><p>{{basics.summary}}</p>{{/if}}',
      '<h2>Work Experience</h2>{{#each experience}}<h3>{{experienceHeading title company}}</h3>{{#if description}}<p>{{description}}</p>{{/if}}{{#each highlights}}<p>{{this}}</p>{{/each}}{{/each}}',
      '{{#if projects}}<h2>Projects</h2>{{#each projects}}<p>{{name}}</p>{{/each}}{{/if}}',
      '<h2>Skills</h2>{{#each skills}}<p>{{name}}</p>{{/each}}',
      '<h2>Education</h2>',
    ].join(''), cssTemplate: '',
  };
  const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  vi.spyOn(api, 'getJob').mockResolvedValue({ id: 'job', title: 'Developer', description: 'Build dashboards with TypeScript.' } as api.JobView);
  vi.spyOn(api, 'getDocuments').mockResolvedValue([{
    id: 'uploaded', ownerId: 'owner', originalFilename: 'resume.docx', mimeType: wordType,
    documentType: 'resume', textExtractionStatus: 'complete', size: 100, checksum: '', createdAt: '',
  }]);
  const originalFile = vi.spyOn(api, 'getOriginalDocumentFile').mockResolvedValue(new Blob(['original'], { type: wordType }));
  vi.spyOn(api, 'getJobMatches').mockResolvedValue({ matches: [] });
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
      stages: { keywordCoverage: { keywords: [{ keyword: 'Docker', source: null, draft: null }] } },
    },
  });
  const suggest = vi.spyOn(api, 'suggestResumeSectionEdit')
    .mockRejectedValueOnce(new Error('There isn’t enough resume evidence.'))
    .mockResolvedValue({ text: 'Ran the reporting service locally using Docker.' });
  const approve = vi.spyOn(api, 'approveGeneratedDocument').mockImplementation(async (id, canonicalResume) => ({
    id, ownerId: 'owner', jobId: 'job', originalResumeId: 'uploaded', status: 'approved', type: 'resume',
    createdAt: '', updatedAt: '', canonicalContent: canonicalResume ?? original,
  }));

  render(
    <MemoryRouter initialEntries={['/jobs/job/tailor?resume=uploaded']}>
      <Routes><Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} /></Routes>
    </MemoryRouter>,
  );
  const generate = await screen.findByRole('button', { name: 'Generate Tailored Resume' });
  await waitFor(() => expect(generate.hasAttribute('disabled')).toBe(false));
  expect(screen.getByRole('heading', { name: 'Keywords by resume section' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Experience keyword suggestions' }).textContent).toContain('TypeScript');
  fireEvent.click(generate);
  await screen.findByRole('button', { name: 'Accept change' });
  const preview = () => screen.getByTitle('Live resume preview').getAttribute('srcdoc');
  const previewDocument = () => new DOMParser().parseFromString(preview() ?? '', 'text/html');
  const previewText = () => previewDocument().body.textContent ?? '';
  expect(screen.getByRole('textbox', { name: 'Professional summary' })).toBeTruthy();
  expect(preview()).not.toContain('Professional Summary');
  fireEvent.click(screen.getByRole('button', { name: 'Accept change' }));
  expect(previewText()).toContain('Developed dashboards.');
  expect(preview()?.indexOf('Professional Summary')).toBeLessThan(preview()?.indexOf('Skills') ?? -1);
  fireEvent.click(screen.getByRole('button', { name: 'Reject change' }));
  expect(preview()).not.toContain('Professional Summary');

  fireEvent.change(screen.getByLabelText('Professional summary'), { target: { value: 'Built internal dashboards.' } });
  expect(previewText()).toContain('Built internal dashboards.');
  fireEvent.click(screen.getByRole('button', { name: 'Preview only' }));
  expect(screen.queryByRole('textbox', { name: 'Professional summary' })).toBeNull();
  expect(previewText()).toContain('Built internal dashboards.');
  fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
  expect(screen.getByRole('button', { name: 'Editor only' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTitle('Live resume preview').closest('section')?.hidden).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Editor + preview' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Professional summary' }).value).toBe('Built internal dashboards.');
  expect([...previewDocument().querySelectorAll('[data-resume-edit]')].map(edit => edit.textContent))
    .toEqual(['Built', 'internal', 'dashboards']);
  expect(preview()).not.toContain('<h2>Projects</h2>');
  fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
  expect(screen.getByText('Edit resume · Add a project').closest('details')?.open).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
  expect(preview()).not.toContain('<h2>Projects</h2>');
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Reporting Dashboard' } });
  expect(previewText()).toContain('Reporting Dashboard');
  expect(previewText()).toContain('Developer, Northline');
  expect(previewText()).not.toContain('Developer at Northline');
  fireEvent.click(screen.getByText('Job keywords', { selector: 'summary' }));
  fireEvent.click(screen.getByRole('button', { name: 'Draft wording for Docker in Experience' }));
  expect(screen.queryByLabelText('What did you actually do?')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Suggest from my resume' }));
  await screen.findByRole('alert');
  expect(suggest).toHaveBeenNthCalledWith(1, 'draft', expect.objectContaining({ evidence: 'Built reports.', facts: '', keyword: 'Docker' }), expect.anything());
  const notes = 'used Docker run reporting service local';
  fireEvent.change(screen.getByLabelText('What did you actually do?'), { target: { value: notes } });
  fireEvent.click(screen.getByRole('button', { name: 'Draft from my notes' }));
  const add = await screen.findByRole('button', { name: 'Add to draft' });
  expect(suggest).toHaveBeenCalledWith('draft', expect.objectContaining({
    kind: 'bullet', facts: notes, keyword: 'Docker', evidence: '', existingWording: '- Built reports.',
  }), expect.anything());
  const firstSuggestion = 'Ran the reporting service locally using Docker.';
  const secondSuggestion = 'Used Docker to run the reporting service locally.';
  suggest.mockResolvedValueOnce({ text: secondSuggestion })
    .mockRejectedValueOnce(new Error('The AI repeated an earlier suggestion.'))
    .mockResolvedValueOnce({ text: 'Ran the reporting service with Docker on a local machine.' });
  const wording = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Suggested wording' });
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
  await waitFor(() => expect(wording.value).toBe(secondSuggestion));
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    facts: notes, keyword: 'Docker', original: '', previousSuggestions: [firstSuggestion],
  }), expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
  expect((await screen.findByRole('alert')).textContent).toContain('repeated an earlier suggestion');
  expect(wording.value).toBe(secondSuggestion);
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
  const acceptedSuggestion = 'Ran the reporting service with Docker on a local machine.';
  await waitFor(() => expect(wording.value).toBe(acceptedSuggestion));
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({ previousSuggestions: [firstSuggestion, secondSuggestion] }), expect.anything());
  expect(previewText()).not.toContain('using Docker.');
  expect(previewText()).not.toContain(acceptedSuggestion);
  fireEvent.click(add);
  expect(previewText()).toContain(acceptedSuggestion);
  expect(previewText()).not.toContain(firstSuggestion);
  expect(previewText().match(/Built reports\./g)).toHaveLength(1);
  expect([...previewDocument().querySelectorAll('mark[data-resume-keyword]')].map(mark => mark.textContent)).toContain('Docker');
  expect(screen.getByText('1 of 1 detected terms covered')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Rewrite one section' }));
  fireEvent.change(screen.getByLabelText('Resume section'), { target: { value: 'experience:0:1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete from draft' }));
  expect(previewText()).not.toContain(acceptedSuggestion);
  expect(previewText()).toContain('Built reports.');
  expect(screen.getByText('0 of 1 detected terms covered')).toBeTruthy();
  suggest.mockResolvedValueOnce({ text: '- Created reports.\n- Created reports.' })
    .mockRejectedValueOnce(new Error('There isn’t enough resume evidence.'));
  fireEvent.click(screen.getByRole('button', { name: 'Rewrite one section' }));
  expect((screen.getByLabelText('Resume section') as HTMLSelectElement).value).toBe('experience:all');
  fireEvent.click(screen.getByRole('button', { name: 'Suggest from my resume' }));
  const applySection = await screen.findByRole('button', { name: 'Apply section to draft' });
  expect(suggest).toHaveBeenCalledWith('draft', expect.objectContaining({ kind: 'section', original: '- Built reports.' }), expect.anything());
  expect(suggest).toHaveBeenCalledWith('draft', expect.objectContaining({ kind: 'section', original: '- Checked invoices.' }), expect.anything());
  expect(previewText()).not.toContain('Created reports.');
  const fallback = screen.getByLabelText('Suggested wording · Analyst, Southline — Whole entry') as HTMLTextAreaElement;
  expect(fallback.value).toBe('- Checked invoices.');
  fireEvent.change(fallback, { target: { value: '- Reviewed invoices.' } });
  fireEvent.click(applySection);
  expect(previewText().match(/Created reports\./g)).toHaveLength(1);
  expect(previewText()).toContain('Reviewed invoices.');
  expect(previewText().match(/Validated records\./g)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Rewrite one section' }));
  fireEvent.change(screen.getByLabelText('Resume section'), { target: { value: 'experience:2:0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete from draft' }));
  expect(previewText()).not.toContain('Validated records');
  expect(previewText()).toContain('Supported monthly audits.');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.queryByText('Verified records.')).toBeNull();
  expect(screen.getByText('Maintained a changelog.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Accept change' }));
  expect(previewText()).toContain('Maintained a changelog.');
  expect([...preview()!.matchAll(/<h2>(.*?)<\/h2>/g)].map(match => match[1])).toEqual([
    'Professional Summary', 'Work Experience', 'Projects', 'Skills', 'Education',
  ]);
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Rewrite one section' }));
  fireEvent.change(screen.getByLabelText('Resume section'), { target: { value: 'experience:0:0' } });
  suggest.mockResolvedValueOnce({ text: 'Prepared reports.' }).mockResolvedValueOnce({ text: 'Produced reports.' });
  fireEvent.click(screen.getByRole('button', { name: 'Suggest from JD' }));
  await screen.findByRole('textbox', { name: 'Suggested wording' });
  expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    jdText: 'Build dashboards with TypeScript.', evidence: expect.stringContaining('Built reports.'), facts: '',
  }), expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
  await waitFor(() => expect(suggest).toHaveBeenLastCalledWith('draft', expect.objectContaining({
    jdText: 'Build dashboards with TypeScript.', previousSuggestions: ['Prepared reports.'],
  }), expect.anything()));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Suggested wording' }).value).toBe('Produced reports.'));
  fireEvent.click(screen.getByRole('button', { name: /^Close$/ }));
  suggest.mockResolvedValueOnce({ text: 'Developed internal dashboards.' });
  fireEvent.click(screen.getByRole('button', { name: 'Humanize summary' }));
  const applySummary = await screen.findByRole('button', { name: 'Apply wording to draft' });
  expect(suggest.mock.lastCall?.[1].original).toBe('Built internal dashboards.');
  fireEvent.change(screen.getByLabelText('Professional summary'), { target: { value: 'Built monthly dashboards.' } });
  expect(applySummary.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^Close$/ }));
  suggest.mockImplementation(async (_id, input) => ({ text: input.kind === 'summary' ? 'Developed monthly dashboards.' : input.original }));
  fireEvent.click(screen.getByRole('button', { name: 'Rewrite current draft' }));
  const applyDraft = await screen.findByRole('button', { name: 'Apply rewrites to draft' });
  expect(suggest.mock.calls.some(([, input]) => input.original === 'Built monthly dashboards.')).toBe(true);
  expect(previewText()).toContain('Built monthly dashboards.');
  fireEvent.click(applyDraft);
  expect(previewText()).toContain('Developed monthly dashboards.');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Morgan A. Chen' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve corrected resume' }));
  await screen.findByRole('link', { name: 'Download resume.docx' });
  expect(screen.getByTitle('Approved resume').getAttribute('srcdoc')).not.toContain('data-resume-');
  expect(screen.getByTitle('Approved resume').getAttribute('srcdoc')).not.toContain('Validated records');
  expect(screen.getByTitle('Original resume text').getAttribute('srcdoc')).toContain('Checked invoices.');
  expect(originalFile).toHaveBeenCalledWith('uploaded', 'preview');
  await waitFor(() => expect(approve).toHaveBeenCalledWith('draft', expect.objectContaining({
    basics: expect.objectContaining({ summary: 'Developed monthly dashboards.' }),
    languages: original.languages,
    skills: [{ name: 'SQL', category: 'Backend' }, { name: 'TypeScript', category: 'Frontend' }],
    experience: [
      expect.objectContaining({ company: 'Northline', highlights: ['Created reports.'] }),
      expect.objectContaining({ company: 'Southline', highlights: ['Reviewed invoices.'] }),
      expect.objectContaining({ company: 'Eastline', description: 'Supported monthly audits.', highlights: ['Maintained a changelog.'] }),
    ],
    projects: [expect.objectContaining({ name: 'Reporting Dashboard' })],
  }), [{ field: 'basics.name', before: 'Morgan Chen', after: 'Morgan A. Chen' }]));
});
