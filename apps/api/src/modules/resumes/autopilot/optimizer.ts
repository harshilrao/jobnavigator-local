import {
  autopilotLimit, autopilotStallLimit, categoryForNewSkill, classifyJobKeywords, containsJobKeyword,
  findJobKeywords, matchTarget, responsibilityTerms, resumeContributionKey, resumeEntry, resumeMatch,
  scanAutoResume, unfinishedWording, uniqueResumeSkills,
  type AutopilotProgress, type AutopilotSection, type CanonicalResume,
} from '@jobnavigator/shared';
import type { z } from 'zod';
import { editable, type matchEdits } from '../tailor/improveMatch';
import { isGroundedRewrite } from '../tailor/resumeRewritePolicy';
import { validateResume } from '../resumeValidation';

export interface AutopilotRun {
  progress: AutopilotProgress;
  baseline: CanonicalResume;
  description: string;
}

const has = (text: string, term: string) => containsJobKeyword(text, term, true);
const duties = new Set(responsibilityTerms.map(([term]) => term));

// Narrow wording equivalents. Never infer a product from a general responsibility.
function equivalentDuties(line: string) {
  if (/\b(no|not|never|without|lack\w*)\b/i.test(line)) return [];
  const equivalents: [RegExp, string][] = [
    [/\b(tested|testing|tests)\b/i, 'Quality assurance'],
    [/\b(quality assurance|QA)\b/i, 'Testing'],
    [/\b(resolved|diagnosed|fixed)\b.*\b(issues|bugs|defects|errors)\b/i, 'Troubleshooting'],
    [/\b(validated|validating)\b.*\b(data|datasets|records)\b/i, 'Data validation'],
    [/\b(improved|streamlined|optimized)\b.*\b(process|processes|workflows)\b/i, 'Process improvement'],
    [/\b(built|developed|created)\b.*\b(websites?|web apps?|web applications?)\b/i, 'Web development'],
  ];
  return equivalents.filter(([pattern]) => pattern.test(line)).map(([, term]) => term);
}

function prioritizeSkills(draft: CanonicalResume, description: string, terms: string[]) {
  const priorities = classifyJobKeywords(description, terms);
  const weights = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  const skills = uniqueResumeSkills(draft.skills);
  const work = [...draft.experience, ...draft.projects];
  const documented = work.flatMap(entry => [entry.description, ...entry.highlights, ...entry.technologies]);
  for (const name of terms) {
    if (duties.has(name) || skills.some(skill => has(skill.name, name))) continue;
    if (documented.some(line => has(line, name))) skills.push({ name, category: categoryForNewSkill(name, skills, description) });
  }
  const rank = (name: string) => {
    const term = terms.find(value => has(name, value));
    return term ? weights[priorities.get(term) ?? 'Medium'] : 4;
  };
  draft.skills = skills.sort((a, b) => rank(a.name) - rank(b.name));
}

export function prepareRun(id: string, baseline: CanonicalResume, description: string, hints: string[]) {
  const terms = findJobKeywords(description, [
    ...hints, ...baseline.skills.map(skill => skill.name),
    ...[...baseline.experience, ...baseline.projects].flatMap(item => item.technologies),
  ]);
  const { score } = resumeMatch(baseline, description, terms);
  const progress: AutopilotProgress = {
    id, terms, initialScore: score, score, history: [], status: 'running', section: 'skills', focus: [], message: '',
  };
  const run: AutopilotRun = { baseline, description, progress };
  const draft = structuredClone(baseline);
  if (score !== null && score < matchTarget) {
    prioritizeSkills(draft, description, terms);
    const next = resumeMatch(draft, description, terms).score;
    if (next === null || next < score) draft.skills = baseline.skills;
    else if (draft.skills.length !== baseline.skills.length
      || draft.skills.some((skill, i) => skill.name !== baseline.skills[i].name || (skill.category ?? '') !== (baseline.skills[i].category ?? ''))) {
      progress.score = next;
      progress.history.push({ section: 'skills', score: next, edits: 1 });
    }
  }
  planNext(run, draft);
  return { run, draft };
}

const sectionNames = { summary: 'your summary', projects: 'project descriptions', experience: 'work experience', skills: 'skills' };
function planNext(run: AutopilotRun, draft: CanonicalResume) {
  const { progress: p, description } = run;
  const { history, terms, score } = p;
  p.focus = [];
  if (score === null) {
    p.status = 'unscored';
    p.message = 'No core requirements detected. Add a more detailed job description to score this resume.';
  } else if (score >= matchTarget) {
    p.status = 'target';
    p.message = history.length ? 'Best draft saved. You can now review and approve it.' : 'This draft already meets the target.';
  } else if (history.length >= autopilotLimit) {
    p.status = 'limit';
    p.message = 'Round limit reached. Best draft saved.';
  } else if (history.length >= autopilotStallLimit && history.slice(-autopilotStallLimit).every(step => !step.edits)) {
    p.status = 'stalled';
    p.message = 'Three rounds produced no improvement. Best draft saved.';
  } else {
    const match = resumeMatch(draft, description, terms);
    const choices: { section: AutopilotSection; focus: string[] }[] = [];
    for (const section of ['experience', 'projects'] as const) {
      const lines = run.baseline[section].flatMap(item => [item.description, ...item.highlights]).filter(Boolean);
      if (!lines.length) continue;
      const support = [...lines, ...lines.flatMap(equivalentDuties),
        ...run.baseline[section].map(item => 'title' in item ? item.title : item.name)];
      const focus = match.missing.flatMap(group => group.split(' or ').filter(term => support.some(line => has(line, term))));
      const short = draft[section].some(item => [item.description, ...item.highlights].some(Boolean)
        && ![item.description, ...item.highlights].some(line => resumeContributionKey(line).split(/\s+/).length >= 5));
      if (focus.length || short) choices.push({ section, focus });
    }
    if (match.summaryTerms.length && match.parts.some(part => part.label === 'Summary relevance' && part.fraction < 1)) {
      choices.push({ section: 'summary', focus: match.summaryTerms });
    }
    if (!choices.length) {
      p.status = 'stalled';
      p.message = 'No more supported edits found. Best draft saved.';
      return;
    }
    // Rotate through remaining sections and try a different phrasing after a rejected pass.
    const last = (section: AutopilotSection) => history.map(step => step.section).lastIndexOf(section);
    const choice = choices.sort((a, b) => last(a.section) - last(b.section))[0];
    p.section = choice.section;
    p.focus = choice.focus.slice(0, 5);
    p.fieldId = targetFields(p, draft)[0]?.id;
    p.message = 'Optimizing ' + sectionNames[p.section] + '…';
  }
}

function summaryFacts(draft: CanonicalResume) {
  return [
    ...draft.skills.map(skill => skill.name),
    ...[...draft.experience, ...draft.projects].flatMap(item =>
      ['title' in item ? item.title : item.name, item.description, ...item.highlights, ...item.technologies]),
  ].filter(Boolean);
}

function targetFields(p: AutopilotProgress, draft: CanonicalResume) {
  const pass = p.history.filter(step => step.section === p.section).length;
  const fields = [...editable(draft)].filter(([id]) => id.startsWith(p.section))
    .map(([id, { text, context }]) => ({
      id, text: text.slice(0, 900), context: context.slice(0, 200),
      useTerms: p.section === 'summary' ? p.focus
        : p.focus.filter(term => [text, context, ...equivalentDuties(text)].some(value => has(value, term))),
    }));
  const focused = fields.filter(item => item.useTerms.length);
  const pool = focused.length ? focused : fields.sort((a, b) => a.text.length - b.text.length);
  const offset = pool.length > 12 ? (pass * 12) % pool.length : 0;
  return [...pool.slice(offset), ...pool.slice(0, offset)].slice(0, 12);
}

export function editRequest({ progress: p, baseline, description }: AutopilotRun, draft: CanonicalResume) {
  const pass = p.history.filter(step => step.section === p.section).length;
  const priority = (line: string) => p.focus.some(term => has([line, ...equivalentDuties(line)].join(' '), term));
  const facts = p.section === 'summary' ? summaryFacts(baseline)
    .sort((a, b) => Number(priority(b)) - Number(priority(a))).join('\n').slice(0, 2500) : undefined;
  const strategies = ['Make the smallest possible change to include the exact phrase in useTerms.',
    'The last pass did not close this gap. Replace an equivalent phrase with the exact job term.',
    'Preserve the original sentence and use the exact job term to describe its purpose.'];
  return {
    section: p.section, focus: p.focus, strategy: strategies[pass % strategies.length], facts,
    posting: description.slice(0, 1800),
    fields: targetFields(p, draft),
  };
}

// Score each replacement independently. Rejected suggestions never become facts for a later round.
export function applyRound(run: AutopilotRun, best: CanonicalResume, request: ReturnType<typeof editRequest>,
  result: z.infer<typeof matchEdits>) {
  const { progress: p, baseline, description } = run;
  if (p.status !== 'running' || p.score === null) return best;
  const original = editable(baseline);
  const offered = new Set(request.fields.map(field => field.id));
  let edits = 0;
  for (const { id, text } of result.edits) {
    if (!offered.delete(id) || /[\r\n<>]/.test(text) || unfinishedWording.test(text)) continue;
    const source = original.get(id);
    const candidate = structuredClone(best);
    const fields = editable(candidate);
    const field = fields.get(id);
    const summary = id === 'summary';
    if (!source || !field || (summary && text.split(/\s+/).length > 65)) continue;
    const facts = summary ? summaryFacts(baseline) : [source.context];
    const equivalents = summary ? facts.flatMap(equivalentDuties) : equivalentDuties(source.text);
    // Only permit new terminology grounded in this entry or a known equivalent duty.
    const allowed = [source.text, ...facts, ...equivalents].join('\n');
    if (p.terms.some(term => (has(field.text, term) && !has(text, term)) || (has(text, term) && !has(allowed, term)))) continue;
    const vocabulary = [...facts, ...equivalents, 'performed used using worked work includes include experience skills focus focused'];
    if (!isGroundedRewrite(source.text, text, p.terms, vocabulary, undefined, summary ? 'summary' : 'entry')) continue;
    if ([...fields.values()].some(item => resumeContributionKey(item.text) === resumeContributionKey(text))) continue;
    field.set(text);
    const before = scanAutoResume(best, p.terms);
    const after = scanAutoResume(candidate, p.terms);
    // A newly covered work term may produce a useful summary suggestion for the next pass.
    const inSection = (issues: typeof before) => issues.filter(issue => issue.section === p.section).length;
    if (inSection(after) > inSection(before) || after.some(issue => issue.level === 'error'
      && !before.some(old => old.section === issue.section && old.message === issue.message))) continue;
    if (validateResume(candidate, baseline).critical.length) continue;
    if (!summary && [...candidate.experience, ...candidate.projects].some(entry => {
      const normalized = resumeEntry(entry);
      return normalized.highlights.length !== entry.highlights.length || normalized.description !== entry.description;
    })) continue;
    const { score } = resumeMatch(candidate, description, p.terms);
    if (score === null || score <= p.score) continue;
    best = candidate;
    p.fieldId = id;
    p.score = score;
    edits++;
    if (score >= matchTarget) break;
  }
  p.history.push({ section: p.section, score: p.score, edits });
  planNext(run, best);
  return best;
}
