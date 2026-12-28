import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PlanView } from '@jobnavigator/shared';
import { ChatgptPlanSettings } from '@/components/ChatgptPlanSettings';
import * as api from '@/lib/api';

const account = { id: 'account', label: 'My plan', connected: true, granted: true };
const options = { enabled: true, models: { write: 'other', verify: '', letter: null } };
const view: PlanView = { active: account.id, accounts: [account], options };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('offers Astra first without overwriting earlier role choices', async () => {
  vi.spyOn(api, 'getPlan').mockResolvedValue(view);
  vi.spyOn(api, 'getPlanModels').mockResolvedValue([
    { slug: 'other', display_name: 'Other' }, { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra' },
  ]);
  const saved = { ...options, astraFirst: true };
  const change = vi.spyOn(api, 'changePlan').mockResolvedValue({ ...view, options: saved });
  render(<ChatgptPlanSettings />);
  await screen.findByText(/GPT-6.3 Astra handles every AI step/);
  const toggle = screen.getByRole('switch', { name: 'Use Astra first' });
  expect(screen.getAllByRole('combobox')).toHaveLength(3);
  fireEvent.click(toggle);
  expect(screen.queryByRole('combobox')).toBeNull();
  const save = screen.getByRole('button', { name: 'Save ChatGPT settings' });
  fireEvent.click(save);
  expect(change).toHaveBeenCalledWith({ action: 'save', id: account.id, options: saved });
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(true));
  fireEvent.click(toggle);
  expect(screen.getAllByRole('combobox').map(item => (item as HTMLSelectElement).value)).toEqual(['other', '', '#fcc']);
});

it('explains when the connected plan has no Astra model', async () => {
  vi.spyOn(api, 'getPlan').mockResolvedValue(view);
  vi.spyOn(api, 'getPlanModels').mockResolvedValue([{ slug: 'other', display_name: 'Other' }]);
  render(<ChatgptPlanSettings />);
  await screen.findByText(/doesn’t list an Astra model/);
  expect((screen.getByRole('switch', { name: 'Use Astra first' }) as HTMLInputElement).disabled).toBe(true);
});
