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
