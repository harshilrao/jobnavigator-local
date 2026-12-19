import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DatabaseMaintenance } from '@/components/DatabaseMaintenance';
import * as api from '@/lib/api';

const preview = {
  revision: 'r1', versions: { keywords: 1, scoring: 3 },
  stats: { jobs: 3, saved: 1, withoutDescription: 1, resumes: 2, applications: 1, documents: 1, reports: 5, archived: 2 },
  counts: { refresh: 2, legacy: 1, version: 0, archive: 1 },
  examples: [{ title: 'Developer', before: ['rest'], after: ['apex', 'soql'] }],
  duplicates: [[{ id: 'job1', title: 'Developer', source: 'indeed' }, { id: 'job2', title: 'Developer', source: 'manual' }]],
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('previews on demand, only submits confirmed selections and links possible duplicates for review', async () => {
  const inspect = vi.spyOn(api, 'previewMaintenance').mockResolvedValue(preview);
  const apply = vi.spyOn(api, 'applyMaintenance').mockResolvedValue({ jobsUpdated: 2, reportsUpdated: 0, skipped: 1 });
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<MemoryRouter><DatabaseMaintenance /></MemoryRouter>);
  expect(inspect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Preview changes'));
  const button = await screen.findByRole('button', { name: 'Apply selected changes' });
  expect(button.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByText(/Possible duplicate groups/));
  expect(screen.getByRole('link', { name: /job1/ }).getAttribute('href')).toBe('/jobs/job1');
  fireEvent.click(screen.getByText(/Preview extracted keywords/));
  expect(screen.getByText(/After · apex · soql/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Refresh keywords/));
  fireEvent.click(button);
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText(/Skipped 1/);
  expect(apply).toHaveBeenCalledWith('r1', ['refresh']);
  expect(screen.queryByText('Apply selected changes')).toBeNull();
});

it('discards outdated previews and requires a new review', async () => {
  vi.spyOn(api, 'previewMaintenance').mockResolvedValueOnce(preview).mockResolvedValueOnce({
    ...preview, counts: { refresh: 0, legacy: 0, version: 0, archive: 0 },
  });
  vi.spyOn(api, 'applyMaintenance').mockRejectedValue(new Error('API 409 Conflict'));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<MemoryRouter><DatabaseMaintenance /></MemoryRouter>);
  fireEvent.click(screen.getByText('Preview changes'));
  fireEvent.click(await screen.findByLabelText(/Archive reports/));
  fireEvent.click(screen.getByText('Apply selected changes'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Records changed'));
  expect(screen.queryByText('Apply selected changes')).toBeNull();
  fireEvent.click(screen.getByText('Preview changes'));
  await screen.findByText(/up to date/);
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
});
