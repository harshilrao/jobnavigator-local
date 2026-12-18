import { classifyJobKeywords, containsJobKeyword, findJobKeywords } from './resumeKeywords';
import { resumeContributionKey } from './resumePresentation';
import { scanAutoResume, type WatchResume } from './resumeWatcher';

export const matchTarget = 80;
type Group = { names: string[]; weight: number };
type Part = { label: string; weight: number; fraction: number; gaps: string[] };
const hits = (text: string, group: Group) => group.names.some(name => containsJobKeyword(text, name, true));
const label = (group: Group) => group.names.join(' or ');

// Count explicit alternatives once, unless the posting separately requires a member.
function requirements(description: string, hints: string[]) {
  // A nested name counts separately only when the posting also uses it independently.
  const detected = findJobKeywords(description, hints);
  const terms = detected.filter(term => {
    const longer = detected.filter(other => other.length > term.length && other.toLowerCase().startsWith(term.toLowerCase() + ' '));
    if (!longer.length) return true;
    const outside = longer.reduce((text, name) => text.replaceAll(name.toLowerCase(), ' '), description.toLowerCase());
    return containsJobKeyword(outside, term);
  });
  const priorities = classifyJobKeywords(description, terms);
  const choices = /\(any (?:language|one|of)\b[^)]*\)|\b(?:one of|either|any of)\s*:?\s*[^;\n.!?]+/gi;
  const outside = description.replace(choices, '');
  const remaining = new Set(terms);
  const groups: Group[] = [];
  const importance = (term: string) => {
    const priority = priorities.get(term);
    return priority === 'Low' || priority === 'High' ? 0 : priority === 'Critical' ? 3 : 1;
  };
  for (const match of description.matchAll(choices)) {
    const names = [...remaining].filter(term => containsJobKeyword(match[0], term) && !containsJobKeyword(outside, term));
    if (names.length < 2) continue;
    names.forEach(name => remaining.delete(name));
    const prefix = description.slice(0, match.index).split(/[.!?\n;]/).pop() ?? '';
    groups.push({ names, weight: /nice to have|optional|preferred|bonus/i.test(prefix) ? 0 : Math.max(1, ...names.map(importance)) });
  }
  for (const name of remaining) groups.push({ names: [name], weight: importance(name) });
  return groups.sort((a, b) => b.weight - a.weight);
}

export function resumeMatch(draft: WatchResume, description: string, hints: string[]) {
  const groups = requirements(description, hints);
  const core = groups.filter(group => group.weight);
  const optional = groups.filter(group => !group.weight);
  const parts: Part[] = [];
  const work = [...draft.experience, ...draft.projects];
  const applied = work.flatMap(item => [item.description, ...item.highlights, ...item.technologies]).join('\n');
  const skills = [...draft.skills.map(skill => skill.name), ...draft.experience.map(role => role.title), applied].join('\n');
  const summary = draft.basics.summary ?? '';
  function coverage(labelText: string, weight: number, list: Group[], text: string, limit = list.length) {
    if (!list.length) return;
    const gaps = list.filter(group => !hits(text, group));
    const sum = (items: Group[]) => items.reduce((n, group) => n + (group.weight || 1), 0);
    const fraction = limit < list.length ? Math.min(1, (list.length - gaps.length) / limit) : 1 - sum(gaps) / sum(list);
    parts.push({ label: labelText, weight, fraction, gaps: fraction === 1 ? [] : gaps.map(label) });
  }
  coverage('Core skills and duties', 30, core, skills);
  coverage('Experience and projects', 25, core, applied);
  coverage('Summary relevance', 15, core, summary, 5);
  const education = description.match(/\b(?:degree|diploma|bachelor|master|phd|doctorate)\b/ig);
  if (education) {
    const degree = draft.education.map(item => item.degree).join('\n');
    const matched = education.some(term => term.toLowerCase() === 'degree'
      ? /\b(?:degree|bachelor|master|doctorate|phd|b\.?sc|b\.?eng)\b/i.test(degree)
      : containsJobKeyword(degree, term));
    parts.push({ label: 'Education wording', weight: 10, fraction: Number(matched), gaps: matched ? [] : ['Check the requested qualification'] });
  }
  const described = work.filter(item => [item.description, ...item.highlights].some(line =>
    line && resumeContributionKey(line).split(/\s+/).length >= 5)).length;
  parts.push({ label: 'Described contributions', weight: 10, fraction: described / Math.max(1, work.length),
    gaps: described && described === work.length ? [] : ['Describe a task and its result for each entry'] });
  const errors = scanAutoResume(draft, hints).filter(item => item.level === 'error');
  parts.push({ label: 'Resume completeness', weight: 5, fraction: errors.length ? 0 : 1, gaps: errors.length ? ['Use Auto detect errors to review incomplete details'] : [] });
  coverage('Preferred skills', 5, optional, skills);
  const total = parts.reduce((n, part) => n + part.weight, 0);
  const earned = parts.reduce((n, part) => n + part.weight * part.fraction, 0);
  const score = core.length ? Math.floor(100 * earned / total + 1e-8) : null;
  const summaryTerms = core.filter(group => hits(skills, group) && !hits(summary, group))
    .map(group => group.names.find(name => containsJobKeyword(skills, name, true))!);
  return { score, parts, summaryTerms, missing: core.filter(group => !hits(applied, group)).map(label) };
}
