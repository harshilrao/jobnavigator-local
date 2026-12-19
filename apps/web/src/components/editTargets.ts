import { roleTitle, type SummaryContext } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';

export type WordingUpdate = { draft: CanonicalResume; replaces?: string[]; summaryContext?: SummaryContext };

export type EditTarget = {
  id: string;
  label: string;
  kind: 'summary' | 'description' | 'bullet';
  original: string;
  evidence: string[];
  existingWording?: string;
  apply: (draft: CanonicalResume, text: string) => CanonicalResume;
  replaces?: string;
};

export function editTargets(resume: CanonicalResume) {
  const details = (entry: { description?: string; highlights: string[]; technologies?: string[]; fieldOfStudy?: string } | undefined) =>
    entry ? [entry.description ?? '', entry.fieldOfStudy ?? '', ...entry.highlights, ...(entry.technologies ?? [])].filter(Boolean) : [];
  const targets: EditTarget[] = [{
    id: 'summary', label: 'Professional summary', kind: 'summary',
    original: resume.basics.summary ?? '', replaces: 'summary',
    evidence: [...resume.experience.flatMap(role => [roleTitle(role.title, role.company), role.company, ...details(role)]),
      ...resume.projects.flatMap(project => [project.name, ...details(project)]), ...resume.skills.map(skill => skill.name)].filter(Boolean),
    apply: (draft: CanonicalResume, text: string): CanonicalResume => ({ ...draft, basics: { ...draft.basics, summary: text } }),
  }];
  for (const section of ['projects', 'education'] as const) {
    resume[section].forEach((entry, index) => {
      const name = 'name' in entry ? entry.name : entry.institution;
      const label = name || `Entry ${index + 1}`;
      const evidence = details(entry);
      const apply = (draft: CanonicalResume, patch: { description?: string; highlights?: string[] }) => {
        if (section === 'education') {
          return { ...draft, education: draft.education.map((item, at) =>
            at === index ? { ...item, highlights: patch.highlights ?? item.highlights } : item) };
        }
        return { ...draft, projects: draft.projects.map((project, at) => at === index ? { ...project, ...patch } : project) };
      };
      const description = 'description' in entry ? entry.description?.trim() ?? '' : '';
      const original = [description, ...entry.highlights.filter(bullet => bullet.trim()).map(bullet => '- ' + bullet.trim())].filter(Boolean).join('\n');
      const field = `${section}[${index}].`;
      if (section !== 'education') targets.push({
        id: `${section}:${index}:description`, label: `${label} — Description`, kind: 'description',
        original: description, evidence, existingWording: entry.highlights.join('\n'),
        replaces: field + 'description', apply: (draft, description) => apply(draft, { description }),
      });
      targets.push({
        id: `${section}:${index}:append`, label: `${label} — New bullet`, kind: 'bullet', original: '', evidence, existingWording: original,
        apply: (draft, text) => apply(draft, { highlights: [...draft[section][index].highlights, text] }),
      });
      entry.highlights.forEach((bullet, position) => {
        if (!bullet.trim()) return;
        targets.push({
          id: `${section}:${index}:${position}`, label: `${label} — Bullet ${position + 1}`,
          kind: 'bullet', original: bullet, evidence,
          existingWording: [description, ...entry.highlights.filter((_, index) => index !== position)].filter(Boolean).join('\n'),
          replaces: field + `highlights[${position}]`,
          apply: (draft, text) => apply(draft, { highlights: draft[section][index].highlights.map((value, at) => at === position ? text : value) }),
        });
      });
    });
  }
  return targets;
}
