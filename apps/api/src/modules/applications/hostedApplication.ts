import { browserPool } from '../resumes/pdfExport';
import type { Browser, Locator, Page } from 'playwright';
import { applicationTarget, providerHosts, type ApplicationTarget } from './applicationTargets';

export interface ApplicationDocuments {
  target: ApplicationTarget;
  profile: Record<string, string | undefined>;
  answers: ReadonlyMap<string, string>;
  resume: Buffer;
  coverLetter?: Buffer;
  prepareCoverLetter?: () => Promise<Buffer>;
}

export type SubmissionResult =
  | { status: 'applied'; message: string }
  | { status: 'action_required' | 'unconfirmed'; message: string };

export const normalizedLabel = (value: string) =>
  value.normalize('NFKD').replace(/\p{Diacritic}/gu, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const fieldNames: Record<string, string[]> = {
  name: ['name', 'full name', 'candidate name', 'legal name'],
  firstName: ['first name', 'given name', 'legal first name'],
  lastName: ['last name', 'family name', 'surname', 'legal last name'],
  email: ['email', 'email address'],
  phone: ['phone', 'phone number', 'mobile phone', 'telephone'],
  location: ['location', 'current location', 'city'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile', 'linkedin profile url'],
  github: ['github', 'github url', 'github profile', 'github profile url'],
  website: ['website', 'website url', 'portfolio', 'portfolio url', 'personal website', 'personal website url'],
};

const fields = new Map(Object.entries(fieldNames).flatMap(([key, labels]) => labels.map(label => [label, key])));
const submit = 'button[type="submit"],input[type="submit"],button:not([type])';
const confirmation = /^(?:thank you for applying|thank you for your application|application submitted(?: successfully)?|your application (?:has been|was) (?:submitted|received)|we received your application)[.!]?$/i;
const needsInput = (message: string): SubmissionResult => ({ status: 'action_required', message });

interface Control {
  label: string;
  name: string;
  id: string;
  type: string;
  required: boolean;
  disabled: boolean;
  visible: boolean;
  value: string;
  options: Array<{ value: string; text: string; disabled: boolean }>;
}

function answersFor(control: Control, input: ApplicationDocuments) {
  const labels = [control.label, control.name, control.id].map(normalizedLabel).filter(Boolean);
  const known = labels.map(label => fields.get(label)).find(Boolean);
  return (known && input.profile[known]) || labels.map(label => input.answers.get(label)).find(Boolean);
}

async function inspect(control: Locator): Promise<Control> {
  return control.evaluate((element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => ({
    label: Array.from(element.labels ?? []).map(label => {
      const text = label.cloneNode(true) as HTMLElement;
      text.querySelectorAll('input, select, textarea, button').forEach(child => child.remove());
      return text.textContent?.trim();
    }).filter(Boolean).join(' ')
      || element.getAttribute('aria-label') || element.getAttribute('placeholder') || '',
    name: element.name,
    id: element.id,
    type: element instanceof HTMLSelectElement ? 'select' : element.type,
    required: element.required || element.getAttribute('aria-required') === 'true',
    disabled: element.matches(':disabled'),
    visible: Boolean(element.getClientRects().length),
    value: element.value,
    options: element instanceof HTMLSelectElement
      ? Array.from(element.options).map(option => ({ value: option.value, text: option.text, disabled: option.disabled }))
      : [],
  }));
}

function samePosting(page: Page, target: ApplicationTarget): boolean {
  return applicationTarget(page.url())?.key === target.key;
}

async function locateApplicationForm(page: Page): Promise<Locator | undefined> {
  const forms = page.locator('form').filter({
    has: page.locator('input[type="email"],input[name="email"],input[id="email"]'),
  });
  try {
    await forms.first().waitFor({ state: 'visible', timeout: 12_000 });
  } catch {
    return undefined;
  }
  if (await forms.count() === 1) return forms.first();
}

/** Populate recognized controls using only the applicant profile and saved answers. */
export async function fillHostedApplication(
  page: Page,
  input: ApplicationDocuments,
  beginSubmission: () => Promise<boolean>,
): Promise<SubmissionResult> {
  await page.goto(input.target.url, { waitUntil: 'domcontentloaded', timeout: 35_000 });
  if (!samePosting(page, input.target)) return needsInput('The posting redirected to a different page. Open it to continue.');
  const captcha = page.locator('iframe[src*="captcha"],[data-sitekey],#captcha');
  const form = await locateApplicationForm(page);
  if (await captcha.count()) return needsInput('The employer requires a verification step. Continue in your browser.');
  if (!form) return needsInput('The employer application form could not be identified. Open the posting to apply.');
  const action = new URL(await form.evaluate((element: HTMLFormElement) => element.action));
  const actionTarget = applicationTarget(action.href);
  if (!providerHosts(input.target).includes(action.hostname) || action.protocol !== 'https:' || action.port
    || (actionTarget && actionTarget.key !== input.target.key)) {
    return needsInput('The form submits to a different provider. Open the posting to continue.');
  }

  const controls = await form.locator('input:not([type="hidden"]), textarea, select').all();
  const data = await Promise.all(controls.map(inspect));
  const operations: Array<() => Promise<unknown>> = [];
  const missing = new Set<string>();
  const plannedRadio = new Set<string>();
  let resumeAttached = false;
  let coverLetter: { control: Locator; required: boolean } | undefined;

  for (const [index, field] of data.entries()) {
    if (field.disabled || ['hidden', 'button', 'submit', 'reset'].includes(field.type)) continue;
    const control = controls[index];
    const label = field.label || field.name || field.id || 'Additional required field';
    if (field.type === 'file') {
      const key = [field.label, field.name, field.id].map(normalizedLabel).join(' ');
      if (/\b(?:resume|résumé|cv)\b/i.test(key) && !resumeAttached) {
        operations.push(() => control.setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: input.resume }));
        resumeAttached = true;
      } else if (/\b(?:cover letter|coverletter)\b/i.test(key) && !coverLetter) {
        coverLetter = { control, required: field.required || /required|\*/i.test(label) };
      } else if (field.required) missing.add(label);
      continue;
    }
    if (!field.visible) continue;

    const answer = answersFor(field, input);
    if (field.type === 'radio') {
      if (plannedRadio.has(field.name)) continue;
      plannedRadio.add(field.name);
      const group = data.map((option, position) => ({ option, position }))
        .filter(({ option }) => !option.disabled && option.name === field.name && option.type === 'radio');
      const groupAnswer = input.answers.get(normalizedLabel(field.name)) || answer;
      const chosen = groupAnswer && group.find(({ option }) =>
        [option.value, option.label].some(value => normalizedLabel(value) === normalizedLabel(groupAnswer)));
      if (chosen) operations.push(() => controls[chosen.position].check());
      else if (group.some(({ option }) => option.required)) missing.add(field.name || label);
    } else if (field.type === 'checkbox') {
      if (answer && /^(yes|true|agree|i agree)$/i.test(answer.trim())) operations.push(() => control.check());
      else if (field.required) missing.add(label);
    } else if (field.type === 'select') {
      const choice = answer && field.options.find(option => !option.disabled && option.value
        && [option.value, option.text].some(value => normalizedLabel(value) === normalizedLabel(answer)));
      if (choice) operations.push(() => control.selectOption(choice.value));
      else if (field.required) missing.add(label);
    } else if (answer && ['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'search'].includes(field.type)) {
      operations.push(() => control.fill(answer));
    } else if (field.required) missing.add(label);
  }

  if (!resumeAttached) missing.add('Resume upload');
  if (coverLetter?.required && !input.coverLetter && !input.prepareCoverLetter) missing.add('Cover letter');
  const controlsRequiringReview = form.locator('[aria-required="true"]:not(input):not(textarea):not(select)');
  if (await controlsRequiringReview.count()) missing.add('Custom required control');
  if (missing.size) return needsInput(`Complete these fields on the employer form or add exact answers to your persona: ${[...missing].slice(0, 8).join(', ')}.`);

  const button = form.locator(submit).filter({ visible: true });
  if (await button.count() !== 1) return needsInput('The form has multiple steps or submission buttons. Continue in your browser.');
  if (coverLetter) {
    const letter = input.coverLetter || (coverLetter.required && await input.prepareCoverLetter?.());
    if (letter) await coverLetter.control.setInputFiles({ name: 'cover-letter.pdf', mimeType: 'application/pdf', buffer: letter });
  }
  for (const perform of operations) await perform();

  const invalid = await form.locator(':invalid').count();
  if (invalid) return needsInput('The employer form still has required or invalid fields. Open it to finish the application.');
  if (!samePosting(page, input.target) || await captcha.count()) return needsInput('The form changed or requires verification. Continue in your browser.');
  if (!await beginSubmission()) return needsInput('This attempt is no longer active.');

  try {
    await button.click({ timeout: 10_000 });
    await page.getByText(confirmation).first().waitFor({ state: 'visible', timeout: 20_000 });
    return { status: 'applied', message: 'The employer form confirmed receipt of the application.' };
  } catch {
    return { status: 'unconfirmed', message: 'The submit action was attempted. Check the employer portal or email before trying again.' };
  }
}

export async function submitHostedApplication(
  input: ApplicationDocuments,
  beginSubmission: () => Promise<boolean>,
): Promise<SubmissionResult> {
  // Use a script-enabled but isolated context. The PDF renderer uses a separate script-disabled context.
  const browser: Browser = await browserPool.getBrowser();
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
  try {
    const hosts = providerHosts(input.target);
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'https:' && !url.port && hosts.includes(url.hostname)) await route.continue();
      else await route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7_500);
    return await fillHostedApplication(page, input, beginSubmission);
  } finally {
    await context.close();
  }
}
