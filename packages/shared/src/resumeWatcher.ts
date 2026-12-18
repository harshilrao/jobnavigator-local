import { summaryWarnings, type SummaryContext } from './summaryWatch';
import { containsJobKeyword } from './resumeKeywords';
import { resumeContributionKey } from './resumePresentation';

type Text = string | null | undefined;
type Entry = { description?: Text; highlights: string[]; startDate?: Text; endDate?: Text };
export type WatchResume = {
  basics: { name: string; email?: Text; phone?: Text; summary?: Text; headline?: Text; github?: Text; linkedin?: Text; website?: Text };
  skills: { name: string; category?: Text }[];
  experience: (Entry & { title: string; company: string; current: boolean; technologies: string[] })[];
  projects: (Entry & { name: string; url?: Text; technologies: string[] })[];
  education: (Entry & { degree: string; institution: string; fieldOfStudy?: Text })[];
};
export type WatchSection = 'contact' | 'skills' | 'summary' | 'experience' | 'projects' | 'education';
export type WatchFinding = { section: WatchSection; level: 'error' | 'review'; message: string };
export type ResumeWatch = { checked: string[]; findings: WatchFinding[]; excerpt?: string; before?: string };

export const unfinishedWording = /\[(?:insert|add|name|company|role|skill|metric|keyword|your|x%)[^\]]*\]|\{\{[^}]+\}\}|\b(?:TODO|TBD|lorem ipsum|as an AI language model)\b/i;

// Compare the earliest possible start to the latest possible end for partial dates.
function dateBound(value: Text, end = false) {
  const parts = /^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(\d{2}))?)?$/.exec(value?.trim().replace(/^(\d{2})[/-](\d{4})$/, '$2-$1') ?? '');
  if (!parts) return undefined;
  const year = Number(parts[1]);
  const month = Number(parts[2] ?? (end ? 12 : 1));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Number(parts[3] ?? (end ? last : 1));
  return day >= 1 && day <= last ? year * 10000 + month * 100 + day : undefined;
}

function resumeWorkText(draft: WatchResume) {
  return [draft.basics.headline, ...draft.skills.map(item => item.name),
    ...draft.experience.flatMap(item => [item.title, item.description, ...item.highlights, ...item.technologies]),
    ...draft.projects.flatMap(item => [item.name, item.description, ...item.highlights, ...item.technologies]),
    ...draft.education.flatMap(item => [item.degree, item.fieldOfStudy, ...item.highlights])].join('\n');
}

// Job Bank writing guidance is advisory. Structural errors and the editor's summary targets are app rules.
export function scanAutoResume(draft: WatchResume, terms: string[], only?: WatchSection, index?: number, context?: SummaryContext) {
  const findings: WatchFinding[] = [];
  const add = (section: WatchSection, message: string, level: WatchFinding['level'] = 'review') =>
    findings.push({ section, message, level });
  function checkLink(section: WatchSection, label: string, url: Text) {
    if (!url?.trim()) return;
    try {
      const parsed = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url);
      if (parsed.hostname.includes('.') && !parsed.username && !parsed.password && !/\s/.test(url)) return;
    } catch { /* Report invalid URLs without visiting private links. */ }
    add(section, 'Check the ' + label + ' link. Use a full web address.');
  }
  const { name, email, phone, summary } = draft.basics;
  if (!only || only === 'contact') {
    for (const field of ['github', 'linkedin', 'website'] as const) checkLink('contact', field, draft.basics[field]);
    if (!name.trim() || unfinishedWording.test(name)) add('contact', 'Enter your full name.', 'error');
    if (!email?.trim() && !phone?.trim()) add('contact', 'Add an email address or phone number.', 'error');
    if (email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) add('contact', 'Correct the email address.', 'error');
    if (phone?.trim() && !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))) add('contact', 'Check the phone number and country code.');
  }
  if (!only || only === 'skills') {
    const names = draft.skills.map(skill => skill.name.trim().toLowerCase());
    if (!names.length) add('skills', 'Consider listing relevant skills.');
    if (names.some(value => !value || unfinishedWording.test(value))) add('skills', 'Complete or remove unfinished skill names.', 'error');
    if (new Set(names).size !== names.length) add('skills', 'Remove repeated skills.');
    if (draft.skills.some(skill => !skill.category?.trim())) add('skills', 'Group uncategorized skills under descriptive headings.');
  }
  function wording(section: WatchSection, text: string, label: string) {
    if (unfinishedWording.test(text)) add(section, label + ' contains unfinished text. Replace it before submitting.', 'error');
    if (section !== 'summary' && /\b(?:I|[Mm]y|me|[Ww]e|[Oo]ur|us)\b/.test(text))
      add(section, label + ' uses personal pronouns. Lead with the work or outcome.');
  }
  for (const section of ['experience', 'projects', 'education'] as const) {
    if (only && only !== section) continue;
    for (const [position, item] of draft[section].entries()) {
      if (index !== undefined && index !== position) continue;
      const label = 'Entry ' + (position + 1);
      if ('company' in item) {
        if (!item.company.trim() || !item.title.trim()) add(section, label + ' needs a job title and employer.', 'error');
        if (!item.startDate || (!item.current && !item.endDate)) add(section, label + ' needs employment dates or a current role designation.');
        if (item.current && item.endDate && !/^(present|current)$/i.test(item.endDate)) add(section, label + ' has both an end date and current status. Check the dates.');
      } else if ('degree' in item) {
        if (!item.degree.trim() || !item.institution.trim()) add(section, label + ' needs a qualification and institution.');
      } else if (!item.name.trim()) add(section, label + ' needs a project name to appear in the preview.', 'error');
      if ('name' in item) checkLink(section, label + ' project', item.url);
      const start = dateBound(item.startDate);
      const end = dateBound(item.endDate, true);
      if ((item.startDate && start === undefined) || (item.endDate && end === undefined && !/^(present|current)$/i.test(item.endDate)))
        add(section, label + ' has an unclear date. Use YYYY or YYYY-MM.');
      if (start !== undefined && end !== undefined && start > end) add(section, label + ' ends before it starts. Correct the dates.', 'error');
      const lines = [item.description ?? '', ...item.highlights].filter(line => line.trim());
      if (!lines.length && section !== 'education') add(section, label + ' needs a concrete contribution or result.');
      if (item.highlights.length > 7) add(section, label + ' has more than seven bullets. Keep the most relevant contributions.');
      if (new Set(lines.map(resumeContributionKey)).size < lines.length) add(section, label + ' repeats a contribution. Keep the clearest version.');
      wording(section, lines.join('\n'), label);
      const weak = item.highlights.findIndex(line => /^(?:responsible for|duties included|tasked with|hired as|worked extensively|hands-on experience with)\b/i.test(line.trim()));
      if (weak >= 0) add(section, label + ', bullet ' + (weak + 1) + ' lists a duty. Start with an action and describe the result.');
    }
  }
  if (!only || only === 'summary') {
    const text = summary?.trim() ?? '';
    for (const message of summaryWarnings(text, terms, context)) add('summary', message);
    if (!text) add('summary', 'Write a short summary connecting your work to the role.');
    else {
      wording('summary', text, 'The summary');
      const count = text.split(/\s+/).length;
      if (count < 45 || count > 65) add('summary', 'The summary has ' + count + ' words. Aim for 45–65 when the details support it.');
      const work = resumeWorkText(draft);
      const relevant = terms.filter(term => containsJobKeyword(work, term, true));
      const missing = relevant.filter(term => !containsJobKeyword(text, term));
      if (relevant.length - missing.length < Math.min(3, relevant.length))
        add('summary', 'Connect a contribution to relevant terms such as ' + missing.slice(0, 3).join(', ') + '.');
      const unsupported = terms.filter(term => containsJobKeyword(text, term, true) && !relevant.includes(term));
      if (unsupported.length) add('summary', 'Terms used only in the summary — ' + unsupported.join(', ') + '.');
    }
  }
  return findings.sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
}
