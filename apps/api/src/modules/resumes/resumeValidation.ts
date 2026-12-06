import { CanonicalResumeSchema, jobKeywordSpellings, resumeEntry } from '@jobnavigator/shared';
import type { CanonicalResume } from './resume.model';

export class ResumeIntegrityError extends Error {
  constructor(issues: string[]) {
    super(issues.join(' '));
  }
}

export function validateResume(value: unknown, source?: CanonicalResume) {
  const critical: string[] = [];
  const warnings: string[] = [];
  const result = CanonicalResumeSchema.safeParse(value);
  if (!result.success) {
    return { critical: result.error.issues.map(issue => `Correct the invalid field ${issue.path.join('.')}.`), warnings };
  }
  const resume = result.data;
  const normalize = (text?: string | null) => (text ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!resume.basics.name.trim()) critical.push('Enter the candidate’s full name.');
  if (source) {
    for (const field of ['name', 'headline', 'email', 'phone', 'location', 'linkedin', 'github', 'website'] as const) {
      if (source.basics[field] && normalize(resume.basics[field]) !== normalize(source.basics[field])) {
        critical.push(`Restore the documented contact or headline field (${field}).`);
      }
    }
    for (const [index, entry] of source.education.entries()) {
      const fields = ['institution', 'degree', 'fieldOfStudy', 'location', 'startDate', 'endDate'] as const;
      if (!resume.education.some(candidate => fields.every(field => !entry[field] || normalize(candidate[field]) === normalize(entry[field])))) {
        critical.push(`Restore the documented institution and qualifications in education entry ${index + 1}.`);
      }
    }
    for (const [index, entry] of source.experience.entries()) {
      const fields = ['company', 'title', 'location', 'startDate', 'endDate'] as const;
      if (!resume.experience.some(candidate => fields.every(field => !entry[field] || normalize(candidate[field]) === normalize(entry[field])))) {
        critical.push(`Restore the documented employer, role, location and dates in experience entry ${index + 1}.`);
      }
    }
    for (const section of ['projects', 'certifications', 'awards'] as const) {
      for (const [index, entry] of (source[section] ?? []).entries()) {
        if (!(resume[section] ?? []).some(candidate => normalize(candidate.name) === normalize(entry.name)
          && (!entry.url || candidate.url === entry.url))) {
          critical.push(`Restore the documented entry and hyperlink in ${section} item ${index + 1}.`);
        }
      }
    }
    for (const section of ['certifications', 'awards'] as const) {
      for (const [index, entry] of (resume[section] ?? []).entries()) {
        if (!(source[section] ?? []).some(candidate => normalize(candidate.name) === normalize(entry.name)
          && normalize(candidate.issuer) === normalize(entry.issuer) && normalize(candidate.date) === normalize(entry.date))) {
          critical.push(`Verify ${section} item ${index + 1} in the source profile before including it.`);
        }
      }
    }
  }
  resume.education.forEach((entry, index) => {
    if (!entry.institution.trim()) warnings.push(`Verify the institution for education entry ${index + 1} against the original resume.`);
  });
  const validDate = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/;
  resume.experience.forEach((entry, index) => {
    if (!validDate.test(entry.startDate) || (!entry.current && !/^(?:present|current)$/i.test(entry.endDate ?? '') &&
      (!entry.endDate || !validDate.test(entry.endDate) || entry.endDate < entry.startDate.slice(0, entry.endDate.length)))) {
      warnings.push(`Verify employment dates in experience entry ${index + 1}. Use YYYY or YYYY-MM and mark ongoing roles as current.`);
    }
  });
  for (const [index, entry] of [...resume.experience, ...resume.projects].entries()) {
    const cleaned = resumeEntry(entry);
    if (cleaned.highlights.length < entry.highlights.filter(line => line.trim()).length || (entry.description.trim() && !cleaned.description)) {
      warnings.push(`Remove repeated or empty wording from work or project entry ${index + 1}.`);
    }
    if (new Set(entry.technologies.map(term => normalize(jobKeywordSpellings(term)[0]))).size < entry.technologies.length) {
      warnings.push(`Remove duplicate technologies from work or project entry ${index + 1}.`);
    }
  }
  const skillKeys = resume.skills.map(skill => normalize(jobKeywordSpellings(skill.name)[0]));
  if (new Set(skillKeys).size < skillKeys.length) warnings.push('Merge duplicate skills and equivalent abbreviations.');
  if (/\b(?:I|my|mine|me)\b/.test(resume.basics.summary ?? '')) warnings.push('Rewrite the professional summary without first-person pronouns.');
  return { critical, warnings };
}
