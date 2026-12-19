import { findJobKeywords, resumeMatch, type CanonicalResume, type MatchBreakdown } from '@jobnavigator/shared';
import { currentDerivedFields } from '../jobs/job-description';

export type RankingBase = { resume: CanonicalResume; originalText?: string };

/** For a profile, quote only fields used as skill evidence. */
export function resumeEvidenceText(resume: CanonicalResume) {
  return [
    ...resume.experience.flatMap(item => [item.description, ...item.highlights, ...item.technologies, item.title]),
    ...resume.projects.flatMap(item => [item.description, ...item.highlights, ...item.technologies]),
    ...resume.skills.map(skill => skill.name),
    resume.basics.summary,
  ].join('\n');
}

/** Shared starting score for job discovery and Autopilot, before any edits. */
export function baseMatch(resume: CanonicalResume, description: string, hints: string[], originalText?: string) {
  const terms = findJobKeywords(description, [
    ...hints, ...resume.skills.map(skill => skill.name),
    ...[...resume.experience, ...resume.projects].flatMap(item => item.technologies),
  ]);
  return { terms, ...resumeMatch(resume, description, terms, originalText) };
}

export function postingMatch(base: RankingBase, job: {
  description?: string; descriptionStatus: string; derivedSkills?: string[]; keywordExtractionVersion?: number; isClosed: boolean;
}): MatchBreakdown | null {
  const description = job.description?.trim();
  if (!description || job.isClosed || ['blocked', 'closed'].includes(job.descriptionStatus)) return null;
  const { score, parts, keywords, earned, total } = baseMatch(base.resume, description, currentDerivedFields(job).derivedSkills, base.originalText);
  return { score: job.descriptionStatus === 'partial' ? null : score, parts, keywords, earned, total };
}
