import {
  containsJobKeyword, keywordEvidenceIn, matchTarget, responsibilityTerms, resumeMatch, resumeMatchForTerms,
  type CanonicalResume, type KeywordAddition, type KeywordCoverage,
} from '@jobnavigator/shared';
import { resumeEvidenceText } from '../resumes/baseMatch';
import { extractDerivedFields } from '../jobs/job-description';
import type { RunWork } from './run.model';

export const termsFor = (work: RunWork) => [...new Set(work.original.keywords.flatMap(group => group.terms))];

export function draftMatch(work: RunWork, draft = work.draft, upload?: string) {
  const { description, progress } = work.optimizer;
  const match = work.agents?.models.keywords ? resumeMatchForTerms : resumeMatch;
  return match(draft, description, progress.terms, upload);
}

// The cover-letter writer has a separate policy for exclusions.
export function baseSupport(work: RunWork, originalText?: string) {
  const parsed = keywordEvidenceIn(resumeEvidenceText(work.optimizer.baseline));
  const upload = originalText ? keywordEvidenceIn(originalText) : undefined;
  return termsFor(work).filter(term => parsed(term) && (!upload || upload(term)));
}

export function supportedInDraft(work: RunWork, draft: CanonicalResume, additions: KeywordAddition[]) {
  const present = keywordEvidenceIn(resumeEvidenceText(draft));
  const supported = new Set([...(work.supportedTerms ?? baseSupport(work)), ...additions.flatMap(a => a.terms)]
    .map(term => term.toLowerCase()));
  return (term: string) => supported.has(term.toLowerCase()) && present(term);
}

export function keywordCoverage(work: RunWork, draft = work.draft): KeywordCoverage {
  const text = resumeEvidenceText(draft);
  const present = (term: string) => containsJobKeyword(text, term, true);
  const groups = work.original.keywords;
  const main = groups.filter(group => group.category !== 'preferred');
  const optional = groups.filter(group => group.category === 'preferred');
  const gaps = main.filter(group => !group.terms.some(present));
  const total = main.length;
  const covered = total - gaps.length;
  return {
    total, covered, needed: Math.max(0, Math.ceil(total * matchTarget / 100) - covered),
    percent: total ? Math.round(1000 * covered / total) / 10 : null,
    preferred: { covered: optional.filter(group => group.terms.some(present)).length, total: optional.length },
    missing: gaps.map(group => group.keyword),
    requiredMissing: gaps.filter(group => group.category === 'required').map(group => group.keyword),
  };
}

export function suggestedTerms(work: RunWork) {
  const gaps = keywordCoverage(work).missing;
  const proposed = new Set(work.comparison?.passes.flatMap(pass =>
    pass.findings?.filter(f => f.decision === 'confirm').flatMap(f => f.terms) ?? []));
  return [...new Set(work.original.keywords.filter(group => gaps.includes(group.keyword))
    .flatMap(group => group.terms).filter(term => proposed.has(term) && !work.comparison?.skipped?.includes(term)))];
}

const duties = new Set(responsibilityTerms.map(([term]) => term));

// Recover explicit tool names omitted by parsing only from simple technical
// skills lists. Keep the actual value for the reviewer, never the category label.
export function omittedSkills(work: RunWork, originalText?: string) {
  const values = (originalText ?? '').split(/\r?\n/).flatMap(line =>
    /^\s*(?:(?:technical|programming|development)\s+)?(?:skills|technologies|languages|tools|frameworks|databases)\s*:/i.test(line)
      ? line.slice(line.indexOf(':') + 1).split(/[,;|]/).map(value => value.trim()) : []);
  const gaps = keywordCoverage(work).missing;
  const missing = work.original.keywords.filter(group => gaps.includes(group.keyword)).flatMap(group => group.terms);
  return [...new Set(values.filter(value => missing.some(term => !duties.has(term) && value.toLowerCase() === term.toLowerCase())))];
}

export function eligibilityChecks(description: string) {
  const checks: string[] = [];
  const years = extractDerivedFields(description).derivedExperienceYears;
  if (years) checks.push('Experience mentioned · ' + years);
  if (/\b(?:authori[zs](?:ed|ation) to work|work authori[zs]ation|eligible to work|work permit|visa sponsorship)\b/i.test(description)) {
    checks.push('Check work authorization and sponsorship requirements');
  }
  return checks;
}
