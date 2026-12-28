import { z } from 'zod';
import {
  categoryForNewSkill, containsJobKeyword, jobKeywordSpellings, postingSkillLists,
  resumeSkillCategory, uniqueResumeSkills,
} from '@jobnavigator/shared';
import { event, record } from '../resumes/autopilot/activity';
import { validateResume } from '../resumes/resumeValidation';
import { excludedSkillClaim, sourcePhrasePattern } from '../resumes/tailor/sourceResumeFacts';
import { resumeEvidenceText } from '../resumes/baseMatch';
import { draftMatch } from './run.coverage';
import type { RunWork } from './run.model';

export const skillInstructions = (grounded = false) => [
  'Extract priority keywords from the entire job posting, including skills embedded in sentences and unfamiliar tools.',
  'Identify specific tools, languages, methods and professional competencies in order of importance. Keep each alternative separate.',
  'Copy each skill exactly as written in the posting. Exclude headings, company names, benefits, dates, eligibility and generic duties.',
  grounded ? 'Only include resumeSkills supported by the supplied work or tools. List other posting terms only in keywords.'
    : 'Suggest relevant resumeSkills for this target role, including tools and skills absent from the current resume.',
  'Infer short category headings appropriate to this role. Reuse suitable existing headings and preserve skill qualifiers.',
  'Return JSON {"keywords":["posting skill"],"resumeSkills":["relevant skill"],"groups":{"category":["skill"]}}. Group all skills by name.',
].join(' ');

export function skillContext(work: RunWork) {
  const { baseline, description } = work.optimizer;
  const entries = [...baseline.experience, ...baseline.projects];
  return {
    posting: description, requirements: work.agents!.requirements,
    existing: baseline.skills.map(({ name, category }) => ({ name, category })),
    tools: [...new Set(entries.flatMap(item => item.technologies))],
    work: entries.flatMap(item => [item.description, ...item.highlights]).filter(Boolean).join('\n').slice(0, 12000),
  };
}

export const skillPlan = z.object({
  keywords: z.array(z.string().trim()).max(100),
  resumeSkills: z.array(z.string().trim()).max(80).optional(),
  groups: z.record(z.array(z.string().trim()).max(160)).optional(),
});

const skillKey = (name: string) => jobKeywordSpellings(name)[0].normalize('NFKC').toLowerCase();
const usable = (value: string) => value.length <= 80 && /\p{L}/u.test(value)
  && !/[\r\n<>@{}:;|]/.test(value) && value.split(/\s+/).length <= 7 && !excludedSkillClaim.test(value);

function exactName(name: string, text: string) {
  if (!usable(name)) return;
  // Retain the actual spelling, even when the model changed the casing.
  const match = sourcePhrasePattern(name).exec(text);
  if (!match || /[+#]/.test(text[match.index + match[0].length] ?? '')) return;
  if (name.length === 1 && match[0] !== name) return;
  return match[0].replace(/\s+/g, ' ');
}

function categoryHints(plan: z.infer<typeof skillPlan>, skills: string[]) {
  const allowed = new Set(skills.map(skillKey));
  const result = new Map<string, string>();
  for (const [raw, members] of Object.entries(plan.groups ?? {})) {
    const category = resumeSkillCategory(raw);
    if (!usable(category) || allowed.has(skillKey(category))) continue;
    for (const name of members) {
      const key = skillKey(name);
      if (allowed.has(key) && !result.has(key)) result.set(key, category);
    }
  }
  return result;
}

export function populateSkills(work: RunWork, plan: z.infer<typeof skillPlan>, upload?: string) {
  const { description, baseline, progress } = work.optimizer;
  const report = work.agents!;
  const existing = uniqueResumeSkills(baseline.skills);
  const posting = description.normalize('NFKC');
  const discovered = plan.keywords.map(name => exactName(name, posting)).filter((name): name is string => !!name);
  // Structured posting lists and exact overlaps remain useful when the model misses a name.
  const tools = [...baseline.experience, ...baseline.projects].flatMap(item => item.technologies);
  const overlaps = [...existing.map(s => s.name), ...tools]
    .map(name => exactName(name, posting)).filter((name): name is string => !!name);
  const listed = postingSkillLists(description).flatMap(group => group.names).filter(usable);
  const names = uniqueResumeSkills([...discovered, ...overlaps, ...listed].map(name => ({ name }))).slice(0, 120).map(s => s.name);
  report.keywords = uniqueResumeSkills(discovered.map(name => ({ name }))).map(s => s.name);

  // Keep the original and draft comparable without requiring a dictionary entry for a new skill.
  progress.terms = names;
  const { score, parts, keywords, earned, total } = draftMatch(work, baseline, upload);
  work.original = { score, parts, keywords, earned, total };
  progress.initialScore = score;
  const suggestions = [...names, ...plan.keywords, ...(plan.resumeSkills ?? []), ...(!existing.length ? tools : [])];
  const original = resumeEvidenceText(baseline);
  const additions = uniqueResumeSkills(suggestions.filter(usable)
    .filter(name => !report.compact || containsJobKeyword(original, name, true))
    .map(name => ({ name })));
  const categories = categoryHints(plan, [...names, ...existing.map(skill => skill.name), ...additions.map(skill => skill.name)]);
  work.skillCategories = names.flatMap(name => {
    const category = categories.get(skillKey(name));
    return category ? [{ name, category }] : [];
  });
  const skills = existing.map(skill => ({ ...skill, category: skill.category || categories.get(skillKey(skill.name)) }));
  for (const { name } of additions) {
    if (skills.some(skill => containsJobKeyword(skill.name, name, true))) continue;
    skills.push({ name, category: categories.get(skillKey(name)) ?? categoryForNewSkill(name, skills, description) });
  }
  const priority = (skill: string) => {
    const rank = names.findIndex(name => containsJobKeyword(skill, name, true));
    return rank === -1 ? names.length : rank;
  };
  const ordered = skills.map(skill => ({ skill, rank: priority(skill.name) }))
    .sort((a, b) => a.rank - b.rank).map(item => item.skill);
  const candidate = { ...work.draft, skills: ordered };
  if (validateResume(candidate).critical.length) throw new Error('The generated skill groups failed resume validation.');
  work.draft = candidate;
  work.best = candidate;
  progress.score = draftMatch(work).score;
  record(progress, event('round', 'Found ' + names.length + ' posting skills and added '
    + (skills.length - existing.length) + ' skills to the draft for review.'));
}
