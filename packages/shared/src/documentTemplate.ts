import Handlebars from 'handlebars';
import { groupResumeSkills, resumeEntry, resumeExperienceEntry, resumeSummary, resumeText, uniqueResumeSkills } from './resumePresentation';
import { normalizeResumeEducation } from './resumeEducation';

const engine = Handlebars.create();

engine.registerHelper('join', (values: unknown, separator: unknown) =>
  Array.isArray(values) ? values.join(typeof separator === 'string' ? separator : ', ') : ''
);
engine.registerHelper('or', (left: unknown, right: unknown) => Boolean(left || right));
engine.registerHelper('dateRange', (start: string, end: string | null, current: boolean) =>
  [start, current === true || /^present$/i.test(end ?? '') ? 'Present' : end].filter(Boolean).join(' – ')
);

function webUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Render the same document for browser previews and HTML/PDF downloads. */
export function roleTitle(title?: string, company?: string): string {
  const role = title?.trim() ?? '';
  const employer = company?.trim();
  if (!employer) return role;
  if (role.toLowerCase() === employer.toLowerCase()) return '';
  const literal = employer.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return role.replace(new RegExp('(?:\\s+(?:at|with)\\s+|\\s*[|·,–—]\\s*|\\s+-\\s+|\\s+)' + literal + '$|\\s*\\(' + literal + '\\)$', 'i'), '').trim();
}

export function experienceHeading(title?: string, company?: string) {
  const role = title?.trim() ?? '';
  const literal = role.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const employer = (company?.trim() ?? '').replace(
    new RegExp('^' + literal + '\\s*(?:[,|·–—]\\s*|\\s+-\\s+|\\s+at\\s+)', 'i'),
    '',
  ).trim();
  return { title: roleTitle(role, employer), company: employer };
}

engine.registerHelper('experienceHeading', (title: string, company: string) => {
  const heading = experienceHeading(title, company);
  return [heading.title, heading.company].filter(Boolean).join(', ');
});

export function renderDocumentTemplate(
  html: string,
  css: string,
  content: Record<string, unknown>,
): string {
  let data = content;
  if (content.basics && typeof content.basics === 'object') {
    const basics = content.basics as Record<string, unknown>;
    const withSafeUrl = (items: unknown) => Array.isArray(items)
      ? items.map(item => ({ ...item, url: webUrl(item?.url) }))
      : [];
    const skills = Array.isArray(content.skills) ? uniqueResumeSkills(content.skills) : [];
    data = {
      ...content,
      basics: {
        ...basics,
        summary: resumeSummary(typeof basics.summary === 'string' ? basics.summary : ''),
        linkedin: webUrl(basics.linkedin),
        github: webUrl(basics.github),
        website: webUrl(basics.website),
      },
      projects: withSafeUrl(content.projects).map(project => resumeEntry({ ...project, name: resumeText(project.name), highlights: project.highlights ?? [] })),
      education: Array.isArray(content.education) ? normalizeResumeEducation(content.education) : content.education,
      certifications: withSafeUrl(content.certifications),
      awards: withSafeUrl(content.awards),
      skills,
      skillGroups: groupResumeSkills(skills),
      experience: Array.isArray(content.experience)
        ? content.experience.map(role => resumeExperienceEntry({
          ...role, highlights: role.highlights ?? [], ...experienceHeading(resumeText(role.title), resumeText(role.company)),
        }))
        : content.experience,
    };
  }

  // Older stored templates used an infix condition before Handlebars was introduced.
  const template = html.replace(
    '{{title}}{{#if company}}{{#if title}} · {{/if}}{{company}}{{/if}}',
    '{{experienceHeading title company}}',
  ).replace(
    /\{\{#if\s+([\w.]+)\s*\|\|\s*([\w.]+)\s*\}\}/g,
    '{{#if (or $1 $2)}}',
  );
  const rendered = engine.compile(template)({ ...data, css });
  return data === content ? rendered : rendered.replace(/&amp;#(?:x20|32);/gi, ' ');
}
