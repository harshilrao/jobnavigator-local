// This function runs in the active document's isolated world. Credentials and
// unselected answers stay in the popup. Recheck every field at fill time.
export function formFields(changes = null) {
  const blocked = /password|passcode|verification code|secret|token|sign in|social security|\b(?:sin|ssn|pin|otp)\b|birth|disab|gender|race|ethnic|pronoun|veteran|consent|certify|signature|citizen|immigr|visa|sponsor|authori[sz]|eligib|right to work|work permit|salary|compensation|\bpay\b|wage|criminal|convict|medical|religio|sexual|bank|passport|credit card|security code|one-time-code|\bcc-|referee|reference |emergency/i;
  const result = [];
  const fields = document.querySelectorAll('input, textarea, select');
  for (const [index, field] of [...fields].entries()) {
    if (field.value.trim() || field.matches(':disabled, [readonly], [multiple], [aria-disabled=true]') ||
        field.closest('[hidden], [inert], [aria-hidden=true]') || !field.getClientRects().length ||
        getComputedStyle(field).visibility !== 'visible' || getComputedStyle(field).opacity === '0' ||
        !['text', 'email', 'tel', 'url', 'textarea', 'select-one'].includes(field.type)) continue;
    const aria = (field.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => document.getElementById(id)?.innerText || '').join(' ').trim();
    const caption = field.labels?.[0]?.cloneNode(true);
    caption?.querySelectorAll('input, textarea, select, button, [hidden]').forEach(node => node.remove());
    const label = (caption?.textContent?.trim() || aria || field.getAttribute('aria-label') || field.placeholder ||
      field.name || field.id || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const hint = [field.name, field.id, field.autocomplete, field.placeholder, field.getAttribute('aria-label'), aria].join(' ');
    if (!label || blocked.test(label + ' ' + hint)) continue;
    const signature = JSON.stringify([label, hint, field.type]);
    if (!changes) {
      result.push({ index, label, signature, type: field.type, auto: field.autocomplete,
        name: field.name || field.id, options: field.options ? [...field.options].slice(0, 500).map(o => o.text.trim()) : null });
      if (result.length >= 100) break;
      continue;
    }
    const change = changes.find(item => item.index === index && item.signature === signature);
    if (!change?.value.trim() || !field.isConnected || field.value.trim()) continue;
    let value = change.value.trim();
    if (field.options) {
      const option = [...field.options].find(o => !o.disabled && o.text.trim().toLowerCase() === value.toLowerCase());
      if (!option?.value) continue;
      value = option.value;
    }
    if (field.maxLength >= 0 && value.length > field.maxLength) continue;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    if (!setter) continue;
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    if (field.value === value) result.push(index);
  }
  return result;
}

const clean = value => (value || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim().replace(/ (required|optional)$/, '');
const aliases = {
  first: ['first', 'given name', 'first name', 'legal first name'],
  last: ['last', 'family name', 'last name', 'surname', 'legal last name'],
  name: ['name', 'full name', 'your name', 'legal name', 'applicant name'],
  email: ['email', 'e mail', 'email address', 'e mail address', 'your email'],
  phone: ['tel', 'telephone', 'phone', 'phone number', 'mobile', 'mobile number', 'mobile phone'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile', 'linkedin profile url'],
  github: ['github', 'github url', 'github profile', 'github profile url'],
  website: ['portfolio', 'portfolio url', 'personal website', 'website', 'website url'],
  location: ['location', 'current location', 'city and state', 'city province'],
  school: ['school', 'university', 'school name', 'college or university'],
  degree: ['degree', 'degree name'], study: ['field of study', 'major'],
  employer: ['current employer', 'current company'], title: ['current job title', 'current position'],
};

export function suggestions(fields, profile) {
  return fields.flatMap(field => {
    const key = clean(field.label);
    const match = [key, clean(field.auto?.split(' ').at(-1)), clean(field.name)]
      .map(hint => Object.keys(aliases).find(k => aliases[k].includes(hint))).find(Boolean);
    const saved = key && profile.answers.find(a => clean(a.question) === key);
    const value = (saved && saved.answer) || (match && profile.contact[match]) || '';
    if (field.options && !field.options.some(o => o.toLowerCase() === value.toLowerCase())) return [];
    if (!value && (!profile.allowActions || field.type !== 'textarea' || key.length < 5)) return [];
    return [{ ...field, value, source: saved ? 'Saved answer' : value ? 'Profile' : 'Optional AI draft' }];
  });
}

export function readPosting() {
  const first = selectors => document.querySelector(selectors)?.innerText?.trim();
  let posting;
  for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const value = JSON.parse(node.textContent);
      posting = [value].flat().flatMap(item => item?.['@graph'] || item)
        .find(item => [item?.['@type']].flat().includes('JobPosting'));
      if (posting) break;
    } catch { /* Ignore malformed metadata. */ }
  }
  const url = new URL(location.href);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (!['jk', 'gh_jid', 'currentJobId', 'jobId', 'job_id', 'id'].includes(key)) url.searchParams.delete(key);
  }
  const selected = window.getSelection()?.toString().trim();
  const body = first('#jobDescriptionText, .jobs-description__content, .show-more-less-html__markup, [data-automation-id="jobPostingDescription"], .job__description, #content .content, .posting-page .section-wrapper');
  const description = selected || body || String(posting?.description || '').replace(/<[^>]+>/g, ' ');
  return {
    title: String(posting?.title || first('.job-details-jobs-unified-top-card__job-title, h1, .posting-headline h2') || document.title).slice(0, 250),
    company: String(posting?.hiringOrganization?.name || first('.job-details-jobs-unified-top-card__company-name, [data-testid="inlineHeader-companyName"]') || '').slice(0, 200),
    description: description.slice(0, 50000), url: url.href,
  };
}
