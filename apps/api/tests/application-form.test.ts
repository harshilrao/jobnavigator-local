import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { applicationFormUrl, prepareApplicationForm } from '../src/modules/applications/application-form';

it('limits assisted entry to recognized hosted application URLs', () => {
  expect(applicationFormUrl('https://boards.greenhouse.io/example/jobs/123?source=board')).toBe(
    'https://job-boards.greenhouse.io/example/jobs/123',
  );
  expect(applicationFormUrl('https://jobs.lever.co/example/5d3767a8-521f-42e0-964c-1941698d879c/')).toBe(
    'https://jobs.lever.co/example/5d3767a8-521f-42e0-964c-1941698d879c/apply',
  );
  for (const url of [
    'http://localhost/jobs/123',
    'https://jobs.lever.co.example.invalid/example',
    'https://user@boards.greenhouse.io/example/jobs/123',
    'https://job-boards.greenhouse.io:8443/example/jobs/123',
    'https://job-boards.greenhouse.io/example',
  ]) expect(applicationFormUrl(url)).toBeUndefined();
});

const executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath();
it.runIf(existsSync(executable))('fills selected fields and blocks fixture submission until manual handoff', async () => {
  let submissions = 0;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.method === 'POST') {
      submissions++;
      response.end('<h1>Fixture receipt</h1>');
      return;
    }
    response.end(`<form method="post">
      <label>Full name <input name="name" autocomplete="name"></label>
      <label>Email <input name="email" type="email"></label>
      <label>Phone <input id="phone" type="tel"></label>
      <label>Authorized to work <select name="eligible"><option value="">Choose</option><option>Yes</option></select></label>
      <button type="submit">Submit application</button>
    </form>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/fixture`;
  try {
    const browser = await chromium.launch({ executablePath: executable, timeout: 5000 });
    try {
      const form = await prepareApplicationForm(browser, url, { fullName: 'Morgan Chen', email: 'morgan@example.invalid' });
      form.page.setDefaultTimeout(3500);
      expect(form.filled).toEqual(['fullName', 'email']);
      expect(await form.page.getByLabel('Full name').inputValue()).toBe('Morgan Chen');
      expect(await form.page.getByLabel('Email').inputValue()).toBe('morgan@example.invalid');
      expect(await form.page.getByLabel('Phone').inputValue()).toBe('');
      expect(await form.page.getByLabel('Authorized to work').inputValue()).toBe('');
      const submit = form.page.getByRole('button', { name: 'Submit application' });
      await submit.click();
      expect(form.page.url()).toBe(url);
      expect(await form.page.evaluate(async () => {
        try { await fetch(location.href, { method: 'POST', signal: AbortSignal.timeout(1000) }); return true; } catch { return false; }
      })).toBe(false);
      expect(submissions).toBe(0);
      await form.continueManually();
      expect(submissions).toBe(0);
      await submit.click();
      await form.page.getByRole('heading', { name: 'Fixture receipt' }).waitFor();
      expect(submissions).toBe(1);
    } finally {
      await browser.close();
    }
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}, 20000);
