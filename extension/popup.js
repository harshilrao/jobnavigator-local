import { formFields, readPosting, suggestions } from './form.mjs';

const el = id => document.getElementById(id);
const status = text => { el('status').textContent = text; };
const store = chrome.storage.session;
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let { token } = await store.get('token');
let snapshot;
let rows = [];
let busy = false;

function showConnection() {
  el('connect').hidden = !!token;
  el('disconnect').hidden = !token;
  document.querySelector('main').hidden = !token;
  el('posting').hidden = el('preview').hidden = true;
  el('answers').replaceChildren();
  el('posting').reset();
  el('token').value = '';
  rows = [];
}
async function disconnect() {
  await store.remove('token');
  token = null;
  showConnection();
}
async function api(path, body) {
  const response = await fetch('http://127.0.0.1:3000/api/extension/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(160000),
  });
  if (response.status === 401) { await disconnect(); throw new Error('Expired or invalid token. Reconnect in Settings.'); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Check the posting, profile and token permissions.');
  }
  return response.json();
}
function on(id, fn, event = 'click') {
  el(id).addEventListener(event, async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    status('Working…');
    try { await fn(); }
    catch (error) { status(error instanceof TypeError ? 'Start JobNavigator at 127.0.0.1:3000 and try again.' : error.message); }
    finally { busy = false; }
  });
}
async function execute(func, args = [], documentId) {
  if (!tab?.url?.startsWith('https://')) throw new Error('Open an HTTPS job or application page first.');
  const active = await chrome.tabs.get(tab.id);
  if (active.url !== tab.url || !active.active) throw new Error('The page changed. Reopen JobNavigator.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, ...(documentId && { documentIds: [documentId] }) }, func, args,
  });
  if (!result) throw new Error('Reopen this popup on the application page.');
  return result;
}
function addRow(item) {
  const block = document.createElement('div');
  const label = document.createElement('label');
  const select = document.createElement('input');
  const value = document.createElement(item.type === 'textarea' ? 'textarea' : 'input');
  const source = document.createElement('small');
  select.type = 'checkbox';
  select.checked = !!item.value;
  select.disabled = !item.value;
  value.value = item.value;
  value.setAttribute('aria-label', item.label + ' response');
  value.addEventListener('input', () => { select.disabled = !value.value.trim(); });
  source.textContent = item.source;
  label.append(select, item.label);
  block.append(label, value, source);
  if (!item.value) {
    const draft = document.createElement('button');
    draft.textContent = 'Draft with AI';
    draft.addEventListener('click', async () => {
      if (busy || !confirm('Send this question and your career details to your configured AI providers for a draft?')) return;
      busy = true;
      draft.disabled = true;
      status('Drafting an answer…');
      try {
        const data = await api('answer', { question: item.label, confirmed: true });
        value.value = data.answer;
        source.textContent = data.model;
        select.disabled = !data.answer;
        select.checked = false;
        status(data.answer ? 'Review the answer and select it to use it.' : 'No supported answer. Write your own response.');
      } catch { status('Draft unavailable. Check your AI connection or write your own response.'); }
      finally { busy = false; draft.disabled = false; }
    });
    block.append(draft);
  }
  el('answers').append(block);
  rows.push({ item, select, value });
}
on('connect', async () => {
  token = el('token').value.trim();
  if (!/^jn_extension_[a-f0-9]{64}$/.test(token)) { token = null; throw new Error('Use a Chrome extension token.'); }
  await api('profile');
  await store.set({ token });
  showConnection();
  status('Connected. Choose a task.');
}, 'submit');
on('disconnect', async () => { await disconnect(); status('Disconnected from this browser.'); });
on('capture', async () => {
  const { result } = await execute(readPosting);
  el('preview').hidden = true;
  el('posting').hidden = false;
  for (const key of ['title', 'company', 'url', 'description']) el(key).value = result[key];
  status(result.description ? '' : 'Paste the job description or select it on the page before capture.');
});
on('posting', async () => {
  const { duplicate } = await api('jobs', {
    ...Object.fromEntries(['title', 'company', 'description', 'url'].map(key => [key, el(key).value.trim()])), confirmed: true,
  });
  el('posting').hidden = true;
  status(duplicate ? 'Already in Jobs.' : 'Saved. Open Jobs to start Autopilot.');
}, 'submit');
on('scan', async () => {
  el('posting').hidden = el('preview').hidden = true;
  const page = await execute(formFields);
  const profile = await api('profile');
  snapshot = page.documentId;
  el('answers').replaceChildren();
  rows = [];
  suggestions(page.result, profile).forEach(addRow);
  el('preview').hidden = !rows.length;
  status(rows.length ? '' : 'No matching empty fields. Check your profile or open the application directly.');
});
on('fill', async () => {
  const changes = rows.filter(row => row.select.checked && !row.select.disabled)
    .map(({ item, value }) => ({ index: item.index, signature: item.signature, value: value.value }));
  if (!changes.length) throw new Error('Select at least one answer.');
  await api('profile'); // Honor revocation between preview and fill.
  const { result } = await execute(formFields, [changes], snapshot);
  el('preview').hidden = true;
  status('Filled ' + result.length + ' of ' + changes.length + ' fields. Check the application before submitting.');
});
showConnection();
el('site').textContent = tab?.url?.startsWith('https://') ? new URL(tab.url).hostname : 'Open an HTTPS application or posting.';
