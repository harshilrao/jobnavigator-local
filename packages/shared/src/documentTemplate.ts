import Handlebars from 'handlebars';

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
    data = {
      ...content,
      basics: {
        ...basics,
        linkedin: webUrl(basics.linkedin),
        github: webUrl(basics.github),
        website: webUrl(basics.website),
      },
      projects: withSafeUrl(content.projects),
      certifications: withSafeUrl(content.certifications),
    };
  }

  // Older stored templates used an infix condition before Handlebars was introduced.
  const template = html.replace(
    /\{\{#if\s+([\w.]+)\s*\|\|\s*([\w.]+)\s*\}\}/g,
    '{{#if (or $1 $2)}}',
  );
  return engine.compile(template)({ ...data, css });
}
