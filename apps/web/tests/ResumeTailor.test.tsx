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
    experience: [], projects: [], skills: [{ name: 'SQL' }, { name: 'TypeScript' }], education: [], certifications: [], languages: [],
  };
  const proposed = {
    ...original,
    basics: { ...original.basics, summary: 'Developed dashboards.' },
    skills: [{ name: 'TypeScript' }, { name: 'SQL' }],
  };
  const template = {
    id: 'template', ownerId: 'owner', name: 'ATS Standard', isDefault: true, isSystem: true, createdAt: '', updatedAt: '',
    htmlTemplate: [
      '{{#if basics.summary}}<h2>Professional Summary</h2><p>{{basics.summary}}</p>{{/if}}',
      '<h2>Work Experience</h2>',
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
      canonicalResume: proposed, originalCanonicalResume: original, htmlPreview: '', warnings: [], generatedDocumentId: 'draft',
      changes: [
        { section: 'summary', field: 'summary', proposed: proposed.basics.summary, reason: '', isNew: true },
        { section: 'skills', field: 'skills', original: 'SQL\nTypeScript', proposed: 'TypeScript\nSQL', reason: '', isNew: false },
      ],
    },
  });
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
  fireEvent.click(generate);
  await screen.findByRole('button', { name: 'Accept change' });
  const preview = () => screen.getByTitle('Live resume preview').getAttribute('srcdoc');
  expect(screen.getByRole('textbox', { name: 'Professional summary' })).toBeTruthy();
  expect(preview()).not.toContain('Professional Summary');
  fireEvent.click(screen.getByRole('button', { name: 'Accept change' }));
  expect(preview()).toContain('Developed dashboards.');
  expect(preview()?.indexOf('Professional Summary')).toBeLessThan(preview()?.indexOf('Skills') ?? -1);
  fireEvent.click(screen.getByRole('button', { name: 'Reject change' }));
  expect(preview()).not.toContain('Professional Summary');

  fireEvent.change(screen.getByLabelText('Professional summary'), { target: { value: 'Built internal dashboards.' } });
  expect(preview()).toContain('Built internal dashboards.');
  expect(preview()).not.toContain('<h2>Projects</h2>');
  fireEvent.click(screen.getByText('Edit resume · Add a project'));
  fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
  expect(preview()).not.toContain('<h2>Projects</h2>');
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Reporting Dashboard' } });
  expect(preview()).toContain('Reporting Dashboard');
  expect([...preview()!.matchAll(/<h2>(.*?)<\/h2>/g)].map(match => match[1])).toEqual([
    'Professional Summary', 'Work Experience', 'Projects', 'Skills', 'Education',
  ]);
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve resume' }));
  await screen.findByRole('link', { name: 'Download resume.docx' });
  expect(originalFile).toHaveBeenCalledWith('uploaded', 'preview');
  await waitFor(() => expect(approve).toHaveBeenCalledWith('draft', expect.objectContaining({
    basics: expect.objectContaining({ summary: 'Built internal dashboards.' }),
    skills: original.skills,
    projects: [expect.objectContaining({ name: 'Reporting Dashboard' })],
  })));
});
