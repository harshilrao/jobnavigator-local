import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { formFields, readPosting, suggestions } from '../form.mjs';

test('previews contact and saved answers without filling protected fields or submitting', async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const page = await browser.newPage();
    await page.setContent('<form onsubmit="event.preventDefault(); window.submitted=true">' +
      '<label>First name<input name="firstName"></label><label>Last name<input name="lastName"></label>' +
      '<label>Email<input type="email" value="keep@example.org"></label><label>Phone<input type="tel"></label>' +
      '<label>Github URL<input type="url"></label><label>What do you build?<textarea></textarea></label>' +
      '<label>Which office?<select><option value="">Choose</option><option value="t">Toronto</option></select></label>' +
      '<label>Expected salary<textarea name="salary"></textarea></label><label>Visa sponsorship<textarea></textarea></label>' +
      '<input type="hidden" name="email"><label hidden>Email<input></label><label>Email<input disabled></label>' +
      '<label>Email<input type="password"></label><label>Consent<input type="checkbox"></label><button>Submit</button></form>');
    const fields = await page.evaluate(formFields);
    const choices = suggestions(fields, { contact: { first: 'Alex', last: 'Chen', phone: '555', github: 'https://example.org' },
      answers: [{ question: 'What do you build?', answer: 'Apps' }, { question: 'Which office?', answer: 'Toronto' }],
      allowActions: true });
    assert.deepEqual(choices.map(item => item.value), ['Alex', 'Chen', '555', 'https://example.org', 'Apps', 'Toronto']);
    assert.equal(await page.locator('[name=firstName]').inputValue(), '');
    await page.locator('input[type=tel]').fill('manually entered');
    await page.locator('label').nth(1).evaluate(el => { el.firstChild.textContent = 'New label'; });
    const filled = await page.evaluate(formFields, choices.filter(item => item.type !== 'url'));
    assert.equal(filled.length, 3);
    assert.equal(await page.locator('[name=firstName]').inputValue(), 'Alex');
    assert.equal(await page.locator('[name=lastName]').inputValue(), '');
    assert.equal(await page.locator('[type=tel]').inputValue(), 'manually entered');
    assert.equal(await page.locator('[type=email]').inputValue(), 'keep@example.org');
    assert.equal(await page.locator('[type=url]').inputValue(), '');
    assert.equal(await page.locator('select').inputValue(), 't');
    assert.equal(await page.locator('textarea').first().inputValue(), 'Apps');
    assert.equal(await page.evaluate(() => window.submitted), undefined);
    await page.route('https://example.invalid/**', route => route.fulfill({ contentType: 'text/html',
      body: '<script type="application/ld+json">{"@type":"JobPosting","title":"Developer","hiringOrganization":{"name":"Example"},"description":"Build apps"}</script>' }));
    await page.goto('https://example.invalid/jobs/42?utm_source=test&token=private');
    assert.deepEqual(await page.evaluate(readPosting), {
      title: 'Developer', company: 'Example', description: 'Build apps', url: 'https://example.invalid/jobs/42',
    });
  } finally { await browser.close(); }
});
