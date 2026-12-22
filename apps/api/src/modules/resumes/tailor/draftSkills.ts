import {
  categoryForNewSkill, containsJobKeyword, responsibilityTerms, uniqueResumeSkills,
  type CanonicalResume,
} from '@jobnavigator/shared';

const duties = new Set(responsibilityTerms.map(([term]) => term));

// These are editable draft suggestions. Keep the source resume unchanged.
export function draftSkills(existing: CanonicalResume['skills'], terms: string[], posting: string) {
  const skills = uniqueResumeSkills(existing).map(skill => ({ ...skill }));
  for (const name of terms) {
    if (!name.trim() || name.length > 80 || /[<>@{}\r\n]/.test(name) || duties.has(name)) continue;
    if (skills.some(skill => containsJobKeyword(skill.name, name, true))) continue;
    skills.push({ name, category: categoryForNewSkill(name, skills, posting) });
  }
  return uniqueResumeSkills(skills);
}
