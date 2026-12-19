import type { CanonicalResume } from '../resume.model';
import type { TailoredResumeResponse } from '../resume.service';
import { uniqueResumeSkills } from '@jobnavigator/shared';

export function resumeChanges(original: CanonicalResume, proposed: CanonicalResume): TailoredResumeResponse['changes'] {
  const changes: TailoredResumeResponse['changes'] = [];
  const compare = (section: string, field: string, before?: string | null, after?: string | null) => {
    if ((before ?? '') === (after ?? '')) return;
    changes.push({
      section, field, original: before, proposed: after ?? '', isNew: !before,
      reason: section === 'skills' ? 'Prioritizes skills supported by your resume and relevant to the job.' : 'Highlights relevant experience from your resume.',
    });
  };
  compare('summary', 'summary', original.basics.summary, proposed.basics.summary);
  for (const section of ['experience', 'projects'] as const) {
    original[section].forEach((entry, index) => {
      const edit = proposed[section][index];
      if (!edit) return;
      compare(section, `${section}[${index}].description`, entry.description, edit.description);
      for (let position = 0; position < Math.max(entry.highlights.length, edit.highlights.length); position++) {
        compare(section, `${section}[${index}].highlights[${position}]`, entry.highlights[position], edit.highlights[position]);
      }
    });
  }
  original.education.forEach((entry, index) => entry.highlights.forEach((line, position) =>
    compare('education', `education[${index}].highlights[${position}]`, line, proposed.education[index]?.highlights[position]),
  ));
  const skillsText = (skills: CanonicalResume['skills']) => uniqueResumeSkills(skills)
    .map(({ name, category }) => category ? `${category} — ${name}` : name).join('\n');
  compare('skills', 'skills', skillsText(original.skills), skillsText(proposed.skills));
  return changes;
}
