import { findJobKeywords, resumeMatch, type CanonicalResume } from '@jobnavigator/shared';

/** Shared starting score for job discovery and Autopilot, before any edits. */
export function baseMatch(resume: CanonicalResume, description: string, hints: string[]) {
  const terms = findJobKeywords(description, [
    ...hints, ...resume.skills.map(skill => skill.name),
    ...[...resume.experience, ...resume.projects].flatMap(item => item.technologies),
  ]);
  return { terms, score: resumeMatch(resume, description, terms).score };
}
