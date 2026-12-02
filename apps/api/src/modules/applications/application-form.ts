import type { Browser, Locator } from 'playwright';
import type { ApplicationContact } from '@jobnavigator/shared';

const greenhouseHosts = new Set(['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io']);
const leverHosts = new Set(['jobs.lever.co', 'jobs.eu.lever.co']);

export function applicationFormUrl(value?: string): string | undefined {
  if (!value) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (greenhouseHosts.has(url.hostname) && /^\/[\w-]+\/jobs\/\d+\/?$/.test(url.pathname)) {
    if (url.hostname === 'boards.greenhouse.io') url.hostname = 'job-boards.greenhouse.io';
  } else if (leverHosts.has(url.hostname) && /^\/[\w-]+\/[a-f0-9-]{36}(?:\/apply)?\/?$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/(?:\/apply)?\/?$/, '/apply');
  } else {
    return;
  }
  url.search = '';
  url.hash = '';
  return url.href;
}

const fields = {
  fullName: 'input[autocomplete="name"], input[name="name"][type="text"]',
  email: 'input[autocomplete="email"], input[type="email"][name="email"], input[type="email"][id="email"]',
  phone: 'input[autocomplete="tel"], input[type="tel"][name="phone"], input[type="tel"][id="phone"]',
} satisfies Record<keyof ApplicationContact, string>;

async function fillContact(form: Locator, contact: ApplicationContact) {
  const filled: Array<keyof ApplicationContact> = [];
  const skipped: Array<keyof ApplicationContact> = [];
  for (const field of Object.keys(fields) as Array<keyof ApplicationContact>) {
    const value = contact[field];
    if (!value) continue;
    const input = form.locator(fields[field]).filter({ visible: true });
    if (await input.count() === 1 && await input.isEditable() && !await input.inputValue()) {
      await input.fill(value, { timeout: 1500 });
      filled.push(field);
    } else {
      skipped.push(field);
    }
  }
  return { filled, skipped };
}

/** Keep external requests paused throughout contact entry and review. */
export async function prepareApplicationForm(browser: Browser, url: string, contact: ApplicationContact) {
  const origin = new URL(url).origin;
  const context = await browser.newContext({
    serviceWorkers: 'block', acceptDownloads: false,
  });
  let phase: 'loading' | 'review' | 'manual' = 'loading';
  try {
    await context.routeWebSocket(/.*/, socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      if (phase === 'manual') return route.continue();
      if (phase !== 'loading' || request.method() !== 'GET' || new URL(request.url()).origin !== origin) return route.abort();
      // Resolve the public page without automatically following redirects.
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 8000 });
        try {
          if (phase !== 'loading' || (response.status() >= 300 && response.status() < 400)) await route.abort();
          else await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (!response?.ok() || page.url() !== url) throw new Error('Application form unavailable');
    const form = page.locator('form').filter({ has: page.locator(Object.values(fields).join(', ')).filter({ visible: true }) });
    await form.first().waitFor({ state: 'visible', timeout: 3500 });
    if (await form.count() !== 1) throw new Error('Application form is ambiguous');
    const challenge = page.locator('iframe[title*="captcha" i], input[autocomplete="one-time-code"]').filter({ visible: true });
    if (await challenge.count()) throw new Error('Application form requires manual verification');
    phase = 'review';
    await context.setOffline(true);
    if (page.url() !== url) throw new Error('Application form changed');
    const reviewGate = await page.evaluateHandle(() => {
      const controller = new AbortController();
      document.addEventListener('submit', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      }, { capture: true, signal: controller.signal });
      return controller;
    });
    const result = await fillContact(form, contact);
    if (!result.filled.length) throw new Error('No compatible empty contact fields');

    return {
      ...result,
      page,
      async continueManually() {
        if (page.isClosed() || page.url() !== url) throw new Error('Application form changed');
        await context.setOffline(false);
        await reviewGate.evaluate(controller => controller.abort());
        await reviewGate.dispose();
        phase = 'manual';
        await page.bringToFront();
      },
    };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}
