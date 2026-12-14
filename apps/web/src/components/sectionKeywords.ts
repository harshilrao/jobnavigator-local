import { containsJobKeyword, jobKeywordSpellings, responsibilityTerms, summaryFocus } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';

const duties = new Set(responsibilityTerms.map(([term]) => term));
const practice = /\b(testing|management|analysis|reporting|design|research|care|planning|communication|collaboration|leadership|training)\b/i;

export function sectionKeywords(description: string, keywords: string[], draft?: CanonicalResume, education?: string) {
  const fields = {
    summary: [draft?.basics.summary ?? ''],
    experience: (draft?.experience ?? []).flatMap(role => [role.title, role.description ?? '', ...role.highlights, ...role.technologies]),
    projects: (draft?.projects ?? []).flatMap(project => [project.name, project.description, ...project.highlights, ...project.technologies]),
    skills: (draft?.skills ?? []).map(skill => skill.name),
    education: (draft?.education ?? []).flatMap(entry => [entry.degree, entry.fieldOfStudy ?? '', ...entry.highlights]),
  };
  const context = [...fields.experience, ...fields.projects, ...fields.skills].join('\n');
  const { focus, terms: detected } = summaryFocus(description, keywords, undefined, context);
  const distinct = new Map<string, string>();
  for (const term of [...focus, ...detected, ...keywords]) {
    const id = jobKeywordSpellings(term)[0].toLowerCase();
    if (!distinct.has(id)) distinct.set(id, term);
  }
  const terms = [...distinct.values()];
  const matches = (section: keyof typeof fields, term: string) => fields[section].some(line =>
    containsJobKeyword(line, term, true) || (section === 'education' && /^degree$/i.test(term)
      && /\b(?:bachelor|master|doctorate|ph\.?d|b\.?sc|m\.?sc|b\.?eng)\b/i.test(line)));
  const tasks = terms.filter(term => duties.has(term) || practice.test(term));
  const skills = terms.filter(term => !duties.has(term) && !/^(communication|collaboration|leadership)$/i.test(term));
  // Include applied skills alongside duties without suggesting every alternative tool for a bullet.
  const tools = skills.filter(term => !tasks.includes(term));
  const relevant = (term: string) => containsJobKeyword(context, term, true);
  const applied = draft ? tools.filter(relevant) : tools.slice(0, 5);
  const experience = [...new Set([...tasks, ...applied, ...terms.filter(term => matches('experience', term))])];
  const summary = focus.length ? focus : terms.slice(0, 12);
  const placement = {
    summary: [...new Set([...summary.filter(term => !draft || !context.trim() || relevant(term) || duties.has(term)), ...terms.filter(term => matches('summary', term))])],
    experience,
    skills,
    projects: draft ? terms.filter(term => matches('projects', term)) : tools.slice(0, 4),
    education: [...new Set([...(education && education.length <= 100 ? [education] : []), ...terms.filter(term => matches('education', term))])],
  };
  function coverage(section: keyof typeof fields) {
    const covered: string[] = [];
    const missing: string[] = [];
    for (const term of placement[section]) (matches(section, term) ? covered : missing).push(term);
    return { covered, missing, total: placement[section].length, other: terms.filter(term => !placement[section].includes(term)) };
  }
  return { terms, coverage, otherTools: tools.filter(term => !experience.includes(term)) };
}
