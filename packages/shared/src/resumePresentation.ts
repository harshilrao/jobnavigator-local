import { containsJobKeyword, jobKeywordSpellings } from './resumeKeywords';

export function resumeText(value?: string | null): string {
  return (value ?? '').replace(/(?:&amp;|&)#(?:x20|32);|&nbsp;|\u00a0/gi, ' ').replace(/[ \t]+/g, ' ').trim();
}

const comparison = (value: string) => value.normalize('NFKC').toLowerCase().replace(/^[-*•▪‣]\s+/, '').replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
export const resumeContributionKey = (value: string) => comparison(resumeText(value))
  .replace(/^(?:built|created|developed)\s+/, 'created ')
  .replace(/^(?:validated|verified)\s+/, 'validated ');
const descriptionSentences = (value?: string | null) => resumeText(value).split(/(?<=[.!?])\s+|\r?\n/).map(resumeText);
const overlapStopWords = new Set(['a', 'an', 'the', 'on', 'in', 'at', 'with', 'for', 'from', 'to', 'of', 'and', 'my', 'during', 'respectively', 'time']);
const contributionWords = (text: string) => (comparison(text).match(/[\p{L}\p{N}]+/gu) ?? [])
  .map(word => /^(?:promoted|promotion)$/.test(word) ? 'promotion' : word)
  .filter(word => !overlapStopWords.has(word));

export function resumeSummary(value?: string | null): string {
  // Keep reviewed sentences intact in the editor, preview and exported files.
  return resumeText(value);
}

type ResumeEntry = { description?: string | null; highlights: string[]; technologies?: string[] };

function formatResumeEntry<T extends ResumeEntry>(entry: T, preserveHighlightPositions = false) {
  const seen = new Set<string>();
  const highlights = entry.highlights.map(line => resumeText(line).replace(/^[-*•▪‣]\s+/, '')).map(line => {
    const key = resumeContributionKey(line);
    if (!key || seen.has(key)) return '';
    seen.add(key);
    return line;
  });
  const highlightWords = highlights.filter(Boolean).map(bullet => new Set(contributionWords(bullet)));
  const descriptionParts = descriptionSentences(entry.description).filter(sentence => {
    const key = resumeContributionKey(sentence);
    if (!key || seen.has(key)) return false;
    const words = contributionWords(sentence);
    if (words.length >= 4 && highlightWords.some(bullet => words.every(word => bullet.has(word)))) return false;
    seen.add(key);
    return true;
  });
  const description = descriptionParts.join(' ');
  const descriptionWords = descriptionParts.map(sentence => new Set(contributionWords(sentence)));
  const distinctHighlights = highlights.map(bullet => {
    const words = contributionWords(bullet);
    return words.length >= 4 && descriptionWords.some(sentence => words.every(word => sentence.has(word))) ? '' : bullet;
  });
  const technologies = entry.technologies?.filter((term, index, terms) =>
    terms.findIndex(other => comparison(jobKeywordSpellings(other)[0]) === comparison(jobKeywordSpellings(term)[0])) === index);
  const additionalTechnologies = technologies?.filter(term =>
    ![description, ...distinctHighlights].some(text => containsJobKeyword(text, term, true)));
  return {
    descriptionParts,
    formatted: { ...entry, description, highlights: preserveHighlightPositions ? distinctHighlights : distinctHighlights.filter(Boolean),
      additionalTechnologies, ...(technologies ? { technologies } : {}) },
  };
}

export function resumeEntry<T extends ResumeEntry>(entry: T, preserveHighlightPositions = false) {
  return formatResumeEntry(entry, preserveHighlightPositions).formatted;
}

export function resumeExperienceEntry<T extends ResumeEntry>(entry: T) {
  const { descriptionParts, formatted } = formatResumeEntry(entry);
  const highlights = [...descriptionParts, ...formatted.highlights]
    .map(line => line.replace(/^(?:[-*](?:\s+|$)|[•▪‣]\s*)/, '').replace(/[.!?;:,]+$/, '').trim())
    .filter(Boolean)
    .map(line => `${line}.`);
  return { ...formatted, description: '', highlights };
}

export function parseResumeSectionWording(text: string) {
  const paragraphs: string[] = [];
  const highlights: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (/^[-*•▪‣]\s+/.test(value)) highlights.push(value);
    else if (value) paragraphs.push(value);
  }
  return resumeEntry({ description: paragraphs.join('\n'), highlights });
}

export function removeResumeHighlight(entry: { description?: string; highlights: string[] }, position: number) {
  const key = resumeContributionKey(entry.highlights[position] ?? '');
  const matches = (line: string) => key && resumeContributionKey(line) === key;
  const sentences = descriptionSentences(entry.description);
  const remaining = sentences.filter(sentence => !matches(sentence));
  return {
    description: remaining.length === sentences.length ? entry.description : remaining.join(' '),
    // Review changes refer to the original bullet positions until approval.
    highlights: entry.highlights.map(line => matches(line) ? '' : line),
  };
}

type ResumeSkill = { name: string; category?: string | null };
export function resumeSkillCategory(value?: string | null): string {
  const category = resumeText(value);
  return /^(?:general|other(?: skills)?|skills|technical skills|imported skills|uncategorized)$/i.test(category) ? '' : category;
}
const skillCategories = [
  { label: 'Salesforce Development', matches: /^(?:lwc|lightning web components(?: \(lwc\))?|apex|batch apex|apex test classes|soql|salesforce|visualforce)$/i },
  { label: 'Salesforce Security and Administration', matches: /^salesforce (?:profiles?|permission sets?|record types?|multi[- ]currency|sharing rules?|field.level security|administration)$/i },
  { label: 'Cloud and Infrastructure', matches: /^(?:aws|amazon web services|aws (?:iam|s3|lambda|vpc|dynamodb)|azure|google cloud(?: platform)?|gcp|docker|kubernetes|k8s)$/i },
  { label: 'Identity and Access Management', matches: /^(?:iam|identity and access management|permission sets?)$/i },
  { label: 'Programming Languages', matches: /^(?:javascript|typescript|java|python|go|golang|c(?:\+\+|#)?|ruby|rust|swift|kotlin|php|dart)$/i },
  { label: 'Databases and Query Languages', matches: /^(?:sql|sql server|microsoft sql server|microsoft access|oracle|postgres(?:ql)?|mysql|mongodb|redis|sqlite|dynamodb)$/i },
  { label: 'Frontend Technologies', matches: /^(?:html5?|css3?|ajax|jquery|react(?:\.js|js)?|angular|vue(?:\.js|js)?|tailwind(?: css)?|bootstrap)$/i },
  { label: 'Operating Systems', matches: /^(?:linux|unix|macos|mac os x|windows)$/i },
  { label: 'Web Servers', matches: /^(?:apache|apache web server|iis|iis server|nginx)$/i },
  { label: 'Content Management and E-commerce', matches: /^(?:wordpress|shopify)$/i },
  { label: 'Backend Frameworks and Runtimes', matches: /^(?:node(?:\.js|js)|express(?:\.js|js)?|spring(?: boot)?|django|flask|fastapi)$/i },
  { label: 'APIs and Web Technology', matches: /^(?:salesforce apis?|web services?|rest(?:ful)? apis?|soap apis?|graphql|webhooks?|http[s]?|json|xml)$/i },
  { label: 'Version Control and Collaboration', matches: /^(?:git|github|gitlab|jira|pull requests?)$/i },
  { label: 'Development Practices', matches: /^(?:agile|scrum|kanban|ci\/cd|salesforce deployments?)$/i },
  { label: 'Testing and debugging', matches: /^(?:testing|debugging|unit testing|regression testing|quality assurance|selenium|playwright|cypress|jest)$/i },
];
function defaultCategory(name: string) {
  const technology = name.replace(/\s+(?:basics|fundamentals)$|\s*\((?:beginner|intermediate|advanced|expert)\)$/i, '');
  return skillCategories.find(({ matches }) => matches.test(technology))?.label;
}

// Respect custom headings such as "Front-End" when adding a related skill.
export function categoryForNewSkill(name: string, skills: ResumeSkill[]) {
  const category = defaultCategory(name);
  if (!category) return undefined;
  const aliases: Record<string, RegExp> = {
    'Frontend Technologies': /^front[ -]?end(?: technologies| development)?$/i,
    'Databases and Query Languages': /\bdatabases?\b/i,
    'Programming Languages': /^programming languages?$/i,
    'Testing and debugging': /\b(?:testing|qa)\b/i,
  };
  const existing = skills.map(skill => resumeSkillCategory(skill.category)).find(label =>
    label.toLowerCase() === category.toLowerCase() || aliases[category]?.test(label));
  return existing || category;
}

export function uniqueResumeSkills<T extends ResumeSkill>(skills: T[]): T[] {
  const seen = new Set<string>();
  return skills.flatMap(skill => {
    const name = resumeText(skill.name);
    const key = comparison(jobKeywordSpellings(name)[0]);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const category = resumeSkillCategory(skill.category) || defaultCategory(name);
    return [{ ...skill, name, category }];
  });
}

export function groupResumeSkills(skills: ResumeSkill[]) {
  const groups = new Map<string, { category: string; names: string[] }>();
  for (const skill of uniqueResumeSkills(skills)) {
    const category = skill.category || '';
    const key = category.toLowerCase();
    const group = groups.get(key) ?? { category, names: [] };
    group.names.push(skill.name);
    groups.set(key, group);
  }
  // Preserve the editor's order, including the relevance ordering chosen by Auto Tailor.
  return [...groups.values()];
}
