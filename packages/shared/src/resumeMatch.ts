import { classifyJobKeywords, containsJobKeyword, findJobKeywords, jobKeywordSpellings, keywordEvidenceIn } from './resumeKeywords';
import { resumeContributionKey } from './resumePresentation';
import { scanAutoResume, type WatchResume } from './resumeWatcher';

export const matchTarget = 80;
// Bump when job-fit points or their interpretation change.
export const jobMatchVersion = 3;
type Group = { names: string[]; weight: number };
type Part = { label: string; weight: number; fraction: number; gaps: string[] };
const label = (group: Group) => group.names.join(' or ');

function weightedScore(parts: Part[]) {
  const total = parts.reduce((sum, part) => sum + part.weight, 0);
  const earned = parts.reduce((sum, part) => sum + part.weight * part.fraction, 0);
  return { score: total ? Math.floor(100 * earned / total + 1e-8) : 0, parts, earned, total };
}

// Count explicit alternatives once, unless the posting separately requires a member.
function requirements(description: string, detected: string[]) {
  // A nested name counts separately only when the posting also uses it independently.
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
    const preference = /nice to have|optional|preferred|bonus/i.test(prefix)
      || (!/any language/i.test(match[0]) && names.every(name => !importance(name)));
    groups.push({ names, weight: preference ? 0 : Math.max(1, ...names.map(importance)) });
  }
  // A bare list ending in "or" is also one choice. Follow only adjacent named
  // terms, so an unrelated duty in a flattened paragraph cannot join the list.
  if (/\bor\b/i.test(outside)) {
    const text = outside.toLowerCase();
    const positions = [...remaining].flatMap(name => jobKeywordSpellings(name).flatMap(spelling => {
      const start = text.indexOf(spelling.toLowerCase());
      const end = start + spelling.length;
      if (start < 0 || /[\p{L}\p{N}]/u.test(text[start - 1] ?? '') || /[\p{L}\p{N}]/u.test(text[end] ?? '')) return [];
      if (containsJobKeyword(text.slice(0, start) + ' ' + text.slice(end), name)) return [];
      return [{ name, start, end }];
    })).sort((a, b) => a.start - b.start || b.end - a.end);
    for (let i = 1; i < positions.length; i++) {
      const separator = (j: number) => text.slice(positions[j - 1].end, positions[j].start);
      if (!/^[ \t]*,?[ \t]+or[ \t]+$/.test(separator(i))) continue;
      let first = i - 1;
      while (first > 0 && /^[ \t]*,[ \t]*$/.test(separator(first))) first--;
      const names = positions.slice(first, i + 1).map(item => item.name);
      if (!names.every(name => remaining.has(name) && importance(name) === importance(names[0]))) continue;
      groups.push({ names, weight: importance(names[0]) });
      names.forEach(name => remaining.delete(name));
    }
  }
  for (const name of remaining) groups.push({ names: [name], weight: importance(name) });
  return groups.sort((a, b) => b.weight - a.weight);
}

export function resumeMatch(draft: WatchResume, description: string, hints: string[], originalText?: string) {
  return resumeMatchForTerms(draft, description, findJobKeywords(description, hints), originalText);
}

/** Both sides of an application comparison use the same already-verified posting terms. */
export function resumeMatchForTerms(draft: WatchResume, description: string, terms: string[], originalText?: string) {
  const groups = requirements(description, terms);
  const core = groups.filter(group => group.weight);
  const optional = groups.filter(group => !group.weight);
  const parts: Part[] = [];
  const work = [...draft.experience, ...draft.projects];
  const applied = work.flatMap(item => [item.description, ...item.highlights, ...item.technologies]).join('\n');
  const skills = [...draft.skills.map(skill => skill.name), ...draft.experience.map(role => role.title), applied].join('\n');
  const summary = draft.basics.summary ?? '';
  const inSkills = keywordEvidenceIn(skills);
  const inWork = keywordEvidenceIn(applied);
  const inSummary = keywordEvidenceIn(summary);
  const inUpload = originalText ? keywordEvidenceIn(originalText) : undefined;
  // An omitted term can earn skill credit. Only the corresponding resume section
  // can earn experience or summary credit. Ignore unsupported parser additions.
  const evidence = new Map(groups.map(group => {
    const supported = inUpload ? group.names.filter(inUpload) : group.names;
    const parsed = supported.find(inWork) ?? supported.find(inSkills);
    const matched = parsed ?? (inUpload ? supported[0] : undefined);
    return [group, {
      keyword: label(group), terms: group.names,
      category: !group.weight ? 'preferred' as const : group.weight === 3 ? 'required' as const : 'core' as const,
      matched, applied: supported.some(inWork), summary: supported.some(inSummary),
      uploadOnly: !!matched && !parsed && !supported.some(inSummary),
    }];
  }));
  function coverage(labelText: string, weight: number, list: Group[], field: 'matched' | 'applied' | 'summary', limit = list.length) {
    if (!list.length) return;
    const gaps = list.filter(group => !evidence.get(group)![field]);
    const sum = (items: Group[]) => items.reduce((n, group) => n + (group.weight || 1), 0);
    const fraction = limit < list.length ? Math.min(1, (list.length - gaps.length) / limit) : 1 - sum(gaps) / sum(list);
    parts.push({ label: labelText, weight, fraction, gaps: fraction === 1 ? [] : gaps.map(label) });
  }
  coverage('Core skills and duties', 30, core, 'matched');
  coverage('Experience and projects', 25, core, 'applied');
  coverage('Summary relevance', 15, core, 'summary', 5);
  const education = description.match(/\b(?:degree|diploma|bachelor|master|phd|doctorate)\b/ig);
  if (education) {
    const degree = draft.education.map(item => item.degree).join('\n');
    const matched = education.some(term => term.toLowerCase() === 'degree'
      ? /\b(?:degree|bachelor|master|doctorate|phd|b\.?sc|b\.?eng)\b/i.test(degree)
      : containsJobKeyword(degree, term));
    parts.push({ label: 'Education wording', weight: 10, fraction: Number(matched), gaps: matched ? [] : ['Check the requested qualification'] });
  }
  coverage('Preferred skills', 5, optional, 'matched');
  const { score: percent, earned, total } = weightedScore(parts);
  const score = core.length ? percent : null;
  const keywords = [...evidence.values()];
  const summaryTerms = keywords.flatMap(item => item.category !== 'preferred' && item.matched && !item.summary ? [item.matched] : []);
  return { score, parts, keywords, earned, total, summaryTerms, missing: core.filter(group => !evidence.get(group)!.applied).map(label) };
}

export type MatchBreakdown = Pick<ReturnType<typeof resumeMatch>, 'score' | 'parts' | 'keywords' | 'earned' | 'total'>;

/** Check a resume once, independently of the job being ranked. */
export function resumeQuality(draft: WatchResume) {
  const work = [...draft.experience, ...draft.projects];
  const described = work.filter(item => [item.description, ...item.highlights].some(line =>
    line && resumeContributionKey(line).split(/\s+/).length >= 5)).length;
  const errors = scanAutoResume(draft, []).filter(item => item.level === 'error');
  const parts: Part[] = [
    { label: 'Described contributions', weight: 10, fraction: described / Math.max(1, work.length),
      gaps: described && described === work.length ? [] : ['Describe a task and its result for each role and project.'] },
    { label: 'Resume completeness', weight: 5, fraction: errors.length ? 0 : 1,
      gaps: errors.map(error => error.message) },
  ];
  return weightedScore(parts);
}

export type ResumeQuality = ReturnType<typeof resumeQuality>;
