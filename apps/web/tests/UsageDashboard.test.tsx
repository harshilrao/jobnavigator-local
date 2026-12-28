import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UsageDashboard } from '@/components/UsageDashboard';
import { ConnectedTools } from '@/components/ConnectedTools';
import * as api from '@/lib/api';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows unpriced plan calls as unknown and refreshes the selected period', async () => {
  const totals = { calls: 3, failures: 1, input: 200, output: 100, cached: 42, fallbacks: 0, latency: 500,
    unmetered: 1, unpriced: 3, usd: 0 };
  const fetch = vi.spyOn(api, 'getUsage').mockResolvedValueOnce({
    days: 7, totals, models: [{ provider: 'chatgpt', model: 'example', ...totals }], daily: [], recent: [],
  }).mockResolvedValueOnce({ days: 1, totals: null, recent: [], daily: [], models: [] });
  render(<UsageDashboard />);
  await screen.findByText('Unknown');
  expect(screen.queryByText('$0.00')).toBeNull();
  fireEvent.change(screen.getByLabelText('Usage period'), { target: { value: '1' } });
  await screen.findByText(/No AI requests/);
  expect(fetch.mock.calls.map(call => call[0])).toEqual([7, 1]);
});

it('issues a read-only MCP token by default and hides the one-time value', async () => {
  vi.spyOn(api, 'listConnections').mockResolvedValue([]);
  const issue = vi.spyOn(api, 'issueConnection').mockResolvedValue({
    kind: 'mcp', allowActions: false, token: 'fixture', expiresAt: '2030-01-01',
  });
  render(<ConnectedTools />);
  const button = screen.getAllByRole('button', { name: 'Create token' })[0];
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByDisplayValue('fixture');
  expect(issue).toHaveBeenCalledWith('mcp', false);
  fireEvent.click(screen.getByText('Hide token'));
  expect(screen.queryByDisplayValue('fixture')).toBeNull();
});
