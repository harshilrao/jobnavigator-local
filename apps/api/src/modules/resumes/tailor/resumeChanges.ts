import type { CanonicalResume } from '../resume.model';
import type { TailoredResumeResponse } from '../resume.service';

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
      entry.highlights.forEach((bullet, position) =>
        compare(section, `${section}[${index}].highlights[${position}]`, bullet, edit.highlights[position]),
      );
    });
  }
  compare('skills', 'skills', original.skills.map(skill => skill.name).join('\n'), proposed.skills.map(skill => skill.name).join('\n'));
  return changes;
}
