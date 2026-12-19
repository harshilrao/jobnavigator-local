import type { CanonicalResume } from '../lib/api';

export const resumeReviewSections = [
  { id: 'contact', label: 'Contact details', headings: [] },
  { id: 'summary', label: 'Summary', headings: ['summary', 'professional summary', 'profile', 'professional profile', 'objective'] },
  { id: 'skills', label: 'Skills', headings: ['skills', 'technical skills', 'core competencies'] },
  { id: 'experience', label: 'Experience', headings: ['experience', 'work experience', 'professional experience', 'employment history'] },
  { id: 'projects', label: 'Projects', headings: ['projects', 'selected projects', 'personal projects'] },
  { id: 'education', label: 'Education', headings: ['education', 'academic background'] },
  { id: 'certifications', label: 'Certifications', headings: ['certifications', 'licenses and certifications'] },
  { id: 'awards', label: 'Awards', headings: ['awards', 'achievements and recognition', 'honors and awards'] },
  { id: 'languages', label: 'Languages', headings: ['languages'] },
] as const;

export type ResumeReviewSection = typeof resumeReviewSections[number]['id'];
export type ResumeWritingSection = Extract<ResumeReviewSection, 'summary' | 'experience' | 'projects' | 'education'>;

export function isWritingSection(section: ResumeReviewSection | null): section is ResumeWritingSection {
  return section === 'summary' || section === 'experience' || section === 'projects' || section === 'education';
}

export function getResumeReviewSections(resume?: CanonicalResume, allowNewRole = false) {
  return resumeReviewSections.filter(({ id }) => {
    if (id === 'experience' && allowNewRole) return true;
    if (id === 'experience' || id === 'certifications' || id === 'awards' || id === 'languages') {
      return Boolean(resume?.[id]?.length);
    }
    return true;
  });
}
