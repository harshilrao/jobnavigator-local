import {
  autopilotLimit, autopilotStallLimit, categoryForNewSkill, classifyJobKeywords, containsJobKeyword,
  findJobKeywords, matchTarget, responsibilityTerms, resumeContributionKey, resumeEntry, resumeMatch,
  scanAutoResume, unfinishedWording, uniqueResumeSkills,
  type AutopilotEvent, type AutopilotProgress, type AutopilotSection, type CanonicalResume,
} from '@jobnavigator/shared';
import type { z } from 'zod';
import { editable, type matchEdits } from '../tailor/improveMatch';
import { isGroundedRewrite, preservesResumeClaims } from '../tailor/resumeRewritePolicy';
import { validateResume } from '../resumeValidation';
import { event, fieldLabel, finishLog, record } from './activity';

export interface AutopilotRun {
  progress: AutopilotProgress;
  baseline: CanonicalResume;
  description: string;
}

const has = (text: string, term: string) => containsJobKeyword(text, term, true);
const duties = new Set(responsibilityTerms.map(([term]) => term));

// Narrow wording equivalents. Never infer a product from a general responsibility.
const equivalents: [RegExp, string][] = [
  [/\b(tested|testing|tests)\b/i, 'Quality assurance'],
  [/\b(verified|checked|inspected|reviewed)\b.{0,90}\b(against specifications|for (?:accuracy|defects|quality))\b/i, 'Quality assurance'],
  [/\b(quality assurance|QA)\b/i, 'Testing'],
  [/\b(helped|assisted|supported|served|advised)\s+(?:\w+\s+){0,3}(customers?|clients?)\b/i, 'Customer service'],
  [/\b(answered|handled|resolved|responded to)\b.{0,50}\b(customer|client)\s+(inquiries|questions|complaints|requests|tickets|issues)\b/i, 'Customer service'],
  [/\bprovided (?:\w+ ){0,2}support to (?:\w+ ){0,2}(customers|clients)\b/i, 'Customer service'],
  [/\b(resolv(?:ed|ing)|solv(?:ed|ing)|fix(?:ed|ing)|correct(?:ed|ing)|troubleshot|debugged)\b.{0,70}\b(problems?|issues?|bugs?|defects?|errors?|failures?)\b/i, 'Problem solving'],
  [/\b(wrote|authored|maintained|created)\b.{0,60}\b(API docs|API documentation|technical guides?|runbooks?|developer guides?)\b/i, 'Technical documentation'],
  [/\b(PostgreSQL|Postgres|MySQL|SQL Server|SQLite|MariaDB)\b/i, 'Relational databases'],
  [/\bMS Access\b/i, 'Microsoft Access'],
  [/\b(resolved|diagnosed|fixed)\b.*\b(issues|bugs|defects|errors)\b/i, 'Troubleshooting'],
  [/\b(validated|validating)\b.*\b(data|datasets|records)\b/i, 'Data validation'],
  [/\b(improved|streamlined|optimized)\b.*\b(process|processes|workflows)\b/i, 'Process improvement'],
  [/\b(built|developed|created)\b.*\b(websites?|web apps?|web applications?)\b/i, 'Web development'],
];
function equivalentDuties(line: string) {
  if (/\b(no|not|never|without|lack\w*|unable|didn't|haven't|wasn't|couldn't)\b/i.test(line)) return [];
  return [...new Set(equivalents.filter(([pattern]) => pattern.test(line)).map(([, term]) => term))];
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

export function prepareRun(id: string, baseline: CanonicalResume, description: string, hints: string[], setup: AutopilotEvent[] = []) {
  const terms = findJobKeywords(description, [
    ...hints, ...baseline.skills.map(skill => skill.name),
    ...[...baseline.experience, ...baseline.projects].flatMap(item => item.technologies),
  ]);
  const { score } = resumeMatch(baseline, description, terms);
  const progress: AutopilotProgress = {
    id, terms, initialScore: score, score, history: [], status: 'running', section: 'skills', focus: [], message: '',
    activity: setup.length ? [...setup] : [event('started', 'Reading the current draft and job description.')],
  };
  record(progress, event('scan', 'Detected ' + terms.length + ' job terms. Starting match '
    + (score === null ? 'unavailable' : score + '%') + ' · Target ' + matchTarget + '%.'));
  const run: AutopilotRun = { baseline, description, progress };
  const draft = structuredClone(baseline);
  if (score !== null && score < matchTarget) {
    prioritizeSkills(draft, description, terms);
    const next = resumeMatch(draft, description, terms).score;
    if (next === null || next < score) {
      draft.skills = baseline.skills;
      record(progress, event('skipped', 'Kept the original skills because reorganizing them reduced the match.'));
    } else if (draft.skills.length !== baseline.skills.length
      || draft.skills.some((skill, i) => skill.name !== baseline.skills[i].name || (skill.category ?? '') !== (baseline.skills[i].category ?? ''))) {
      progress.score = next;
      progress.history.push({ section: 'skills', score: next, edits: 1 });
      const added = draft.skills.filter(skill => !baseline.skills.some(item => item.name === skill.name));
      record(progress, event('round', 'Organized skills by job relevance. '
        + (added.length ? 'Included ' + added.length + ' skills found in your work. ' : '') + score + '% → ' + next + '%.', 1));
    } else record(progress, event('scan', 'Checked skills. No reordering or additions needed.'));
  }
  planNext(run, draft);
  if (progress.status === 'running') record(progress, event('queued', 'Queued the first rewrite for Ollama.'));
  return { run, draft };
}

const sectionNames = { summary: 'your summary', projects: 'project descriptions', experience: 'work experience', skills: 'skills' };
const batchSize = 12;

// A missing literal keyword is not proof that the model has nothing useful to review.
// Give each batch of existing text a bounded pass, prioritizing actual watcher findings.
function reviewSection(draft: CanonicalResume, p: AutopilotProgress) {
  const fields = [...editable(draft).keys()];
  const findings = scanAutoResume(draft, p.terms);
  const sections = (['experience', 'projects', 'summary'] as const).map(section => {
    const passes = p.history.filter(step => step.review && step.section === section).length;
    const count = fields.filter(id => id.startsWith(section)).length;
    const issues = findings.filter(item => item.section === section).length;
    const available = section !== 'summary' || (issues > 0 && Boolean(draft.basics.summary?.trim() || summaryFacts(draft).length));
    return { section, issues, passes, eligible: available && passes * batchSize < count };
  });
  return sections.filter(item => item.eligible)
    .sort((a, b) => a.passes - b.passes || Number(!a.issues) - Number(!b.issues))[0];
}

function planNext(run: AutopilotRun, draft: CanonicalResume) {
  const { progress: p, description } = run;
  const { history, terms, score } = p;
  p.focus = [];
  p.review = false;
  if (score === null) {
    p.status = 'unscored';
    p.message = 'No core requirements detected. Add a more detailed job description to score this resume.';
  } else if (score >= matchTarget) {
    p.status = 'target';
    p.message = history.length ? 'Best draft saved. Automatic editing has stopped.' : 'This draft already meets the target. No rewrite needed.';
  } else if (history.length >= autopilotLimit) {
    p.status = 'limit';
    p.message = 'Round limit reached. Best draft saved.';
  } else if (history.length >= autopilotStallLimit && history.slice(-autopilotStallLimit).every(step => !step.edits)) {
    p.status = 'stalled';
    p.message = autopilotStallLimit + ' consecutive rounds produced no improvement. Best draft saved.';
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
    const repeated = history.length >= 2 && history.slice(-2).every(step =>
      !step.edits && !step.review && step.section === history.at(-1)?.section);
    if (!choices.length || repeated) {
      const review = reviewSection(draft, p);
      if (review) {
        p.review = true;
        p.section = review.section;
        p.fieldId = targetFields(p, draft)[0]?.id;
        p.message = 'Reviewing ' + sectionNames[p.section] + ' with Ollama…';
        record(p, event('scan', (repeated ? 'Two attempts made no progress.' : 'No direct keyword edit found.')
          + ' Checking ' + sectionNames[p.section]
          + ' for transferable work and wording fixes' + (review.issues ? ' · ' + review.issues + ' flagged.' : '.')));
        return;
      }
      if (!choices.length) {
        p.status = 'stalled';
        p.message = history.some(step => step.review)
          ? 'Ollama reviewed the available wording. No further verified improvements found. Best draft saved.'
          : 'No editable work, project or summary details available. Best draft saved.';
        finishLog(p, draft, description, run.baseline.basics.summary);
        return;
      }
    }
    // Rotate through remaining sections and try a different phrasing after a rejected pass.
    const last = (section: AutopilotSection) => history.map(step => step.section).lastIndexOf(section);
    const choice = choices.sort((a, b) => last(a.section) - last(b.section))[0];
    p.section = choice.section;
    p.focus = choice.focus.slice(0, 5);
    p.fieldId = targetFields(p, draft)[0]?.id;
    p.message = 'Optimizing ' + sectionNames[p.section] + '…';
    return;
  }
  finishLog(p, draft, description, run.baseline.basics.summary);
}

function summaryFacts(draft: CanonicalResume) {
  return [
    ...draft.skills.map(skill => skill.name),
    ...[...draft.experience, ...draft.projects].flatMap(item =>
      ['title' in item ? item.title : item.name, item.description, ...item.highlights, ...item.technologies]),
  ].filter(Boolean);
}

function targetFields(p: AutopilotProgress, draft: CanonicalResume) {
  const pass = p.history.filter(step => step.section === p.section && !!step.review === !!p.review).length;
  const fields = [...editable(draft)].filter(([id]) => id.startsWith(p.section))
    .map(([id, { text, context }]) => ({
      id, text: text.slice(0, 900), context: p.review ? undefined : context.slice(0, 200),
      useTerms: p.section === 'summary' ? p.focus
        : p.focus.filter(term => [text, context, ...equivalentDuties(text)].some(value => has(value, term))),
    }));
  const focused = fields.filter(item => item.useTerms.length);
  if (p.review) return fields.slice(pass * batchSize, (pass + 1) * batchSize);
  const pool = focused.length ? focused : fields.sort((a, b) => a.text.length - b.text.length);
  const offset = pool.length > batchSize ? (pass * batchSize) % pool.length : 0;
  return [...pool.slice(offset), ...pool.slice(0, offset)].slice(0, batchSize);
}

export function editRequest({ progress: p, baseline, description }: AutopilotRun, draft: CanonicalResume) {
  const pass = p.history.filter(step => step.section === p.section).length;
  const priority = (line: string) => p.focus.some(term => has([line, ...equivalentDuties(line)].join(' '), term));
  const summarySource = p.review ? [...baseline.experience, ...baseline.projects]
    .flatMap(item => [item.description, ...item.highlights]).filter(Boolean) : [];
  const facts = p.section === 'summary' ? (summarySource.length ? summarySource : summaryFacts(baseline))
    .sort((a, b) => Number(priority(b)) - Number(priority(a))).join('\n').slice(0, 2500) : undefined;
  const strategies = ['Make the smallest possible change to include the exact phrase in useTerms.',
    'The last pass did not close this gap. Replace an equivalent phrase with the exact job term.',
    'Preserve the original sentence and use the exact job term to describe its purpose.'];
  return {
    section: p.section, focus: p.focus, facts,
    strategy: p.review ? 'Review existing wording. Address the supplied checks while retaining concrete details and job terms.'
      : strategies[pass % strategies.length],
    review: p.review ? {
      checks: scanAutoResume(draft, p.terms, p.section).map(item => item.message).slice(0, 10),
      gaps: resumeMatch(draft, description, p.terms).missing.slice(0, 24),
    } : undefined,
    posting: description.slice(0, 1800),
    fields: targetFields(p, draft),
  };
}

// Allow a duty to become an action without adding new responsibilities.
const forms = new Map(Object.entries({
  assisting: ['assist', 'assisted'], answering: ['answer', 'answered'], building: ['build', 'built'],
  checking: ['check', 'checked'], correcting: ['correct', 'corrected'], creating: ['create', 'created'],
  developing: ['develop', 'developed'], handling: ['handle', 'handled'], maintaining: ['maintain', 'maintained'],
  managing: ['manage', 'managed'], processing: ['process', 'processed'], resolving: ['resolve', 'resolved'],
  reviewing: ['review', 'reviewed'], supporting: ['support', 'supported'], testing: ['test', 'tested'],
  updating: ['update', 'updated'], validating: ['validate', 'validated'], writing: ['write', 'wrote'],
}));
function actionForms(line: string) {
  return (line.toLowerCase().match(/[a-z]+/g) ?? []).flatMap(word => forms.get(word) ?? []);
}

// When a review also changes facts, try just the suggested opening action with the original details.
function wordingFix(original: string, proposal: string) {
  const duty = /^(?:responsible for|duties included|tasked with)\s+/i;
  let text: string;
  if (/^I [a-z]/.test(original)) text = original.slice(2);
  else if (duty.test(original)) {
    const body = original.replace(duty, '');
    if (!forms.has(body.split(/\s+/)[0].toLowerCase()) || /[,;]/.test(body)) return;
    text = body.replace(/(^|\band )([a-z]+ing)\b/gi, (_, lead: string, verb: string) =>
      lead + (forms.get(verb.toLowerCase())?.[1] ?? verb));
    if (/\band [a-z]+ing\b/i.test(text)) return;
  } else return;
  const action = text.split(/\s+/)[0];
  if (!action || action.toLowerCase() !== proposal.split(/\s+/)[0].toLowerCase()) return;
  const minimal = text[0].toUpperCase() + text.slice(1);
  return minimal !== proposal ? minimal : undefined;
}

function preservesDetails(before: string, after: string) {
  if (!preservesResumeClaims(before, '', after)) return false;
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = new Set(words(after));
  const filler = new Set('i me my we our us the a an for to of on at as is am are was were with and responsible duties included tasked'.split(' '));
  const details = words(before).filter(word => !filler.has(word));
  return details.every(word => kept.has(word) || forms.get(word)?.some(form => kept.has(form)));
}

// Score each replacement independently. Rejected suggestions never become facts for a later round.
export function applyRound(run: AutopilotRun, best: CanonicalResume, request: ReturnType<typeof editRequest>,
  result: z.infer<typeof matchEdits>) {
  const { progress: p, baseline, description } = run;
  if (p.status !== 'running' || p.score === null) return best;
  const original = editable(baseline);
  const offered = new Set(request.fields.map(field => field.id));
  const round = p.history.length + 1;
  const startingScore = p.score;
  const proposals = result.edits.map(edit => ({ ...edit, minimal: false }));
  const initial = editable(best);
  let edits = 0;
  for (const [index, { id, text, minimal }] of proposals.entries()) {
    // Never put arbitrary model text or unrecognized field IDs into the log.
    if (!minimal && !offered.delete(id)) {
      record(p, event('skipped', 'Ollama returned a repeated field or a field outside this request.', round));
      continue;
    }
    const skip = (reason: string) => {
      record(p, event('skipped', fieldLabel(id) + (minimal ? ' · Wording only' : '') + ' · ' + reason, round));
      if (request.review && !minimal && id !== 'summary') {
        const fix = wordingFix(initial.get(id)?.text ?? '', text);
        if (fix) proposals.push({ id, text: fix, minimal: true });
      }
    };
    if (/[\r\n<>]/.test(text) || unfinishedWording.test(text)) {
      skip('The suggestion contained unfinished text or invalid formatting.');
      continue;
    }
    const source = original.get(id);
    const candidate = structuredClone(best);
    const fields = editable(candidate);
    const field = fields.get(id);
    const summary = id === 'summary';
    if (!source || !field) { skip('The original field was unavailable.'); continue; }
    if (summary && text.split(/\s+/).length > 65) { skip('The summary exceeded 65 words.'); continue; }
    if (text === field.text) { skip('Ollama repeated the existing wording.'); continue; }
    const facts = summary ? summaryFacts(baseline) : p.review ? [] : [source.context];
    const equivalents = summary ? facts.flatMap(equivalentDuties) : equivalentDuties(source.text);
    // Only permit new terminology grounded in this entry or a known equivalent duty.
    const allowed = [source.text, ...facts, ...equivalents].join('\n');
    const dropped = p.terms.find(term => has(field.text, term) && !has(text, term));
    if (dropped) { skip('Would remove the existing term “' + dropped + '”.'); continue; }
    const unsupported = p.terms.find(term => has(text, term) && !has(allowed, term));
    if (unsupported) { skip('The source did not support “' + unsupported + '” here.'); continue; }
    const vocabulary = [...facts, ...equivalents, ...actionForms(source.text),
      'performed used using worked work includes include experience skills focus focused provided through by while apply applied applying'];
    if (!isGroundedRewrite(source.text, text, p.terms, vocabulary, undefined, summary ? 'summary' : 'entry')) {
      skip('The wording or numbers could not be verified against the source.');
      continue;
    }
    if ([...fields.values()].some(item => resumeContributionKey(item.text) === resumeContributionKey(text))) {
      skip('The wording duplicated an existing contribution.');
      continue;
    }
    field.set(text);
    const before = scanAutoResume(best, p.terms);
    const after = scanAutoResume(candidate, p.terms);
    // A newly covered work term may produce a useful summary suggestion for the next pass.
    const inSection = (issues: typeof before) => issues.filter(issue => issue.section === p.section).length;
    if (inSection(after) > inSection(before) || after.some(issue => issue.level === 'error'
      && !before.some(old => old.section === issue.section && old.message === issue.message))) {
      skip('The resume watcher found additional issues.');
      continue;
    }
    if (validateResume(candidate, baseline).critical.length) { skip('The resume failed the integrity check.'); continue; }
    if (!summary && [...candidate.experience, ...candidate.projects].some(entry => {
      const normalized = resumeEntry(entry);
      return normalized.highlights.length !== entry.highlights.length || normalized.description !== entry.description;
    })) { skip('Formatting would remove or alter another contribution.'); continue; }
    const { score } = resumeMatch(candidate, description, p.terms);
    const resolved = inSection(before) - inSection(after);
    const fewerIssues = resolved > 0 && after.length < before.length;
    if (score === p.score && fewerIssues && !preservesDetails(field.text, text)) {
      skip('The wording fix would drop original details.');
      continue;
    }
    if (score === null || score < p.score || (score === p.score && !fewerIssues)) {
      skip(score === null ? 'The edit could not be scored.' : score === p.score
        ? 'The match stayed at ' + score + '%.' : 'The match would fall from ' + p.score + '% to ' + score + '%.');
      continue;
    }
    const gained = p.terms.filter(term => !has(field.text, term) && has(text, term));
    record(p, event('accepted', fieldLabel(id) + (minimal ? ' · Wording only' : '') + ' · ' + p.score + '% → ' + score + '%.'
      + (resolved > 0 ? ' Cleared ' + resolved + (resolved === 1 ? ' watcher issue.' : ' watcher issues.') : '')
      + (gained.length ? ' Added ' + gained.join(', ') + '.' : ''), round));
    best = candidate;
    p.fieldId = id;
    p.score = score;
    edits++;
    if (score >= matchTarget) {
      const remaining = result.edits.length - index - 1;
      if (remaining > 0) record(p, event('skipped', 'Target reached. Left ' + remaining
        + (remaining === 1 ? ' further suggestion' : ' further suggestions') + ' unprocessed.', round));
      break;
    }
  }
  p.history.push({ section: p.section, score: p.score, edits, review: p.review });
  const outcome = !result.edits.length ? 'Ollama proposed no changes.' : !edits ? 'Kept the previous draft.'
    : 'Saved ' + edits + (edits === 1 ? ' edit.' : ' edits.');
  record(p, event('round', outcome + ' Match ' + startingScore + '% → ' + p.score + '%.', round));
  planNext(run, best);
  return best;
}
