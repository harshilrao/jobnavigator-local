import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ApplicationRunView } from '@jobnavigator/shared';
import { ApplicationAutopilot } from '@/pages/ApplicationAutopilot';
import * as api from '@/lib/api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const run: ApplicationRunView = {
  id: 'run', jobId: 'job', resumeId: 'base', title: 'Salesforce Developer', company: 'Example',
  status: 'review', step: 'review', assisted: false, events: [], revision: 5, updatedAt: new Date().toISOString(),
  message: 'Review your package.',
  tailored: { score: 67, earned: 50.25, total: 75, parts: [], keywords: [
    { keyword: 'Flow', category: 'required', terms: ['Flow'], matched: undefined, applied: false, summary: false, uploadOnly: false },
    { keyword: 'REST', category: 'core', terms: ['REST'], matched: undefined, applied: false, summary: false, uploadOnly: false },
    { keyword: 'Git or Gearset', category: 'preferred', terms: ['Git', 'Gearset'], matched: undefined, applied: false, summary: false, uploadOnly: false },
  ] },
  review: { contact: { name: 'Applicant' }, changes: [], warnings: [], additional: '', questions: [],
    summary: 'Developer', useOriginal: false, resumeHtml: 'Draft', letterHtml: 'Letter',
    keywordTargets: [{ id: 'summary', label: 'Summary and skills' }, { id: 'experience:0', label: 'Developer · Example' }],
  },
};

it('previews multiple selections without requiring evidence, then applies the reviewed sentence and keeps answers', async () => {
  const preview = vi.spyOn(api, 'previewApplicationKeywords').mockResolvedValue({
    sentence: 'Worked with Salesforce Flow and REST APIs.', score: 83, source: 'ollama',
  });
  const send = vi.spyOn(api, 'controlApplicationRun').mockResolvedValue({ ...run, status: 'running', step: 'letter', review: undefined });
  vi.spyOn(api, 'getApplicationRun').mockResolvedValue(run);
  render(<MemoryRouter initialEntries={['/applications/runs/run']}><Routes>
    <Route path="/applications/runs/:runId" element={<ApplicationAutopilot />} />
  </Routes></MemoryRouter>);
  fireEvent.change(await screen.findByLabelText('Additional questions and answers'), { target: { value: 'Available next week.' } });
  expect(screen.getByRole('checkbox', { name: 'Git' })).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Gearset' })).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Flow' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'REST' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve and export PDF' }).disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox', { name: /Where did you use/ }), { target: { value: 'experience:0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate sentence' }));
  await screen.findByText('Projected draft match · 67% → 83%');
  expect(preview).toHaveBeenCalledWith('run', { terms: ['Flow', 'REST'], revision: 5, target: 'experience:0', notes: '' });
  expect(send).not.toHaveBeenCalled();
  const sentence = 'Used Salesforce Flow and REST APIs for billing.';
  fireEvent.change(screen.getByLabelText('Review and edit the sentence'), { target: { value: sentence } });
  expect(screen.queryByText(/Projected draft match/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and add to draft' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith('run', {
    action: 'addKeywords', revision: 5, terms: ['Flow', 'REST'], target: 'experience:0', sentence,
    confirmed: true, answers: [], additional: 'Available next week.',
  }));
});

it('offers one optional group of unselected skills before preparing the letter', async () => {
  const confirm: ApplicationRunView = { ...run, step: 'confirm',
    eligibility: ['Experience mentioned · 3+ years'],
    coverage: { covered: 4, total: 8, percent: 50, needed: 3, preferred: { covered: 1, total: 3 },
      missing: ['Flow', 'REST', 'SOAP API', 'DevOps'], requiredMissing: ['Flow'] },
    review: { ...run.review!, letterHtml: undefined, suggestedTerms: ['Flow', 'REST'],
      comparison: { passes: [{ reference: { summary: 'Illustrative summary', skills: ['Flow', 'REST'],
        sections: [{ title: 'Front Developer', id: 'experience:0', bullets: ['Led a hypothetical project.'] }] },
        findings: [{ decision: 'exclude', claim: 'Led a hypothetical project.', target: 'experience:0', terms: [] }] }] } },
  };
  const send = vi.spyOn(api, 'controlApplicationRun').mockResolvedValue({ ...run, status: 'running', step: 'letter', review: undefined });
  vi.spyOn(api, 'getApplicationRun').mockResolvedValue(confirm);
  render(<MemoryRouter initialEntries={['/applications/runs/run']}><Routes>
    <Route path="/applications/runs/:runId" element={<ApplicationAutopilot />} />
  </Routes></MemoryRouter>);
  await screen.findByText('Which of these skills have you used?');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  expect(screen.getByText(/4 of 8 required and core groups/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Approve and export/ })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: 'Git' })).toBeNull();
  expect(screen.getAllByRole<HTMLInputElement>('checkbox').every(input => !input.checked)).toBe(true);
  fireEvent.click(screen.getByText('Illustrative resume and comparison'));
  expect(screen.getByText('Led a hypothetical project.')).toBeTruthy();
  const skip = screen.getByRole<HTMLButtonElement>('button', { name: /Skip suggestions/ });
  fireEvent.click(screen.getByRole('checkbox', { name: 'REST' }));
  expect(skip.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
  fireEvent.click(skip);
  await waitFor(() => expect(send).toHaveBeenCalledWith('run', {
    action: 'skipSuggestions', revision: run.revision, answers: [], additional: '',
  }));
});
