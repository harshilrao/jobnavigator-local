import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { formFields, readPosting } from '../form.mjs';

test('popup checks its connection, previews, saves, and sends only selected fields to the original document', async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const employer = await browser.newPage();
    const popup = await browser.newPage({ viewport: { width: 390, height: 590 } });
    popup.setDefaultTimeout(5000);
    await employer.route('https://example.invalid/**', route => route.fulfill({ contentType: 'text/html',
      body: '<h1>Engineer</h1><div id="jobDescriptionText">Build SQL dashboards</div>' +
        '<label>First name<input></label><label>Phone<input></label><label>What have you built?<textarea></textarea></label>' }));
    await employer.goto('https://example.invalid/jobs/100');
    const calls = [];
    const mutations = [];
    await popup.route('https://popup.invalid/**', async route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const contentType = { 'popup.html': 'text/html', 'popup.css': 'text/css',
        'popup.js': 'text/javascript', 'form.mjs': 'text/javascript' }[name];
      if (!contentType) return route.abort();
      return route.fulfill({ contentType, body: await readFile(new URL('../' + name, import.meta.url)) });
    });
    // The real scripts run in Chromium. Simulate only Chrome's extension bridge and the loopback API.
    await popup.exposeFunction('execute', async ({ name, args, target }) => {
      if (args.length) mutations.push({ target, args });
      const result = await employer.evaluate(name === 'readPosting' ? readPosting : formFields, args[0]);
      return [{ result, documentId: 'original' }];
    });
    await popup.exposeFunction('record', event => calls.push(event));
    await popup.addInitScript(() => {
      const tab = { id: 3, active: true, url: 'https://example.invalid/jobs/100' };
      const session = {};
      window.chrome = window.chrome || {};
      Object.assign(window.chrome, {
        tabs: { query: async () => [tab], get: async () => tab },
        storage: { session: { get: async () => session, set: async data => Object.assign(session, data),
          remove: async key => { delete session[key]; } } },
        scripting: { executeScript: ({ func, args, target }) => window.execute({ name: func.name, args, target }) },
      });
      window.fetch = async (url, init) => {
        await window.record({ url, body: init.body && JSON.parse(init.body), auth: !!init.headers.Authorization });
        if (url.endsWith('/jobs')) return Response.json({ duplicate: false });
        if (url.endsWith('/answer')) return Response.json({ answer: 'I built SQL dashboards.', model: 'test' });
        return Response.json({ contact: { first: 'Alex', phone: '555' }, answers: [], allowActions: true });
      };
    });
    await popup.goto('https://popup.invalid/popup.html');
    const token = 'jn_extension_' + 'a'.repeat(64);
    await popup.locator('#token').fill(token);
    await popup.getByText('Connect until Chrome closes').click();
    await popup.locator('#capture').click();
    await popup.getByText('Save to Jobs').click();
    await popup.getByText(/Saved. Open Jobs/).waitFor();
    assert.deepEqual(calls[1].body, { title: 'Engineer', company: '', description: 'Build SQL dashboards',
      url: 'https://example.invalid/jobs/100', confirmed: true });
    await popup.locator('#scan').click();
    await popup.getByLabel('Phone', { exact: true }).uncheck();
    assert.equal(await employer.locator('input').first().inputValue(), '');
    popup.once('dialog', dialog => dialog.accept());
    await popup.getByText('Draft with AI').click();
    await popup.getByText('Review the answer and select it to use it.').waitFor();
    assert.equal(await popup.getByLabel('What have you built?', { exact: true }).isChecked(), false);
    await popup.getByLabel('What have you built?', { exact: true }).check();
    await popup.locator('#fill').click();
    await popup.getByText(/Filled 2 of 2/).waitFor();
    assert.equal(await employer.locator('input').first().inputValue(), 'Alex');
    assert.equal(await employer.locator('input').last().inputValue(), '');
    assert.equal(await employer.locator('textarea').inputValue(), 'I built SQL dashboards.');
    assert.equal(mutations.length, 1);
    assert.deepEqual(mutations[0].target.documentIds, ['original']);
    assert.equal(JSON.stringify(mutations).includes(token), false);
    assert.equal(JSON.stringify(mutations).includes('555'), false);
    assert.ok(calls.every(call => call.auth && call.url.startsWith('http://127.0.0.1:3000/api/extension/')));
    await popup.locator('#disconnect').click();
    await popup.locator('#token').waitFor();
  } finally { await browser.close(); }
});
