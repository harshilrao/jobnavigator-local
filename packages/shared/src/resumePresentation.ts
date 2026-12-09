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
  return resumeText(value)
    .replace(/(^|[.!?]\s+)I bring\s+/gi, '$1')
    .replace(/(^|[.!?]\s+)I (earned|developed|built|supported|led|worked|managed|designed)\b/gi,
      (_, start: string, verb: string) => start + verb[0].toUpperCase() + verb.slice(1).toLowerCase());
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
  { label: 'Salesforce Development', matches: /^(?:lwc|lightning web components(?: \(lwc\))?|apex|batch apex|apex test classes|soql|sosl|salesforce|visualforce|(?:salesforce )?flow builder|salesforce flows?|salesforce cli(?: \(sfdx\))?|sfdx)$/i },
  { label: 'Salesforce Security and Administration', matches: /^salesforce (?:profiles?|permission sets?|record types?|multi[- ]currency|sharing rules?|field.level security|administration)$/i },
  { label: 'Cloud and Infrastructure', matches: /^(?:aws|amazon web services|aws (?:iam|lambda|dynamodb)|(?:aws )?(?:ec2|s3|vpc|cloudwatch|ecs|eks|rds)|azure|google cloud(?: platform)?|gcp|docker|kubernetes|k8s|heroku|vms?|virtual machines?)(?: \([^()]+\))?$/i },
  { label: 'Operating Systems', matches: /^(?:windows|macos|mac os(?: x)?|linux)$/i },
  { label: 'Infrastructure as Code', matches: /^(?:terraform|opentofu|pulumi|(?:aws )?cloudformation|ansible|bicep)$/i },
  { label: 'DevOps and CI/CD', matches: /^(?:ci\/cd|github actions|gitlab ci(?:\/cd)?|jenkins|azure (?:devops|pipelines)|circleci|argo ?cd|travis ci)$/i },
  { label: 'Identity and Access Management', matches: /^(?:iam|identity and access management|permission sets?)$/i },
  { label: 'Programming Languages', matches: /^(?:javascript|typescript|java|python|go|golang|c(?:\+\+|#)?|ruby|rust|swift|kotlin|php|dart|scala|r|bash|powershell)$/i },
  { label: 'Databases and Query Languages', matches: /^(?:sql|postgres(?:ql)?|mysql|mongodb|redis|sqlite|dynamodb|sql server|mariadb|cassandra)$/i },
  { label: 'Frontend Technologies', matches: /^(?:html5?|css3?|react(?:\.js|js)?|angular(?:js)?|vue(?:\.js|js)?|next(?:\.js|js)|nuxt(?:\.js|js)?|svelte(?:kit)?|tailwind(?: css)?|bootstrap|jquery|sass|scss|ejs)$/i },
  { label: 'Backend Frameworks and Runtimes', matches: /^(?:node(?:\.js|js)|express(?:\.js|js)?|nest(?:\.js|js)|spring(?: boot)?|django|flask|fastapi|asp\.net(?: core)?|\.net(?: core)?|laravel|ruby on rails|deno|bun)$/i },
  { label: 'APIs and Web Technology', matches: /^(?:salesforce apis?|web services?|rest(?:ful)? apis?|soap apis?|graphql|webhooks?|http[s]?|json|xml|ajax)$/i },
  { label: 'Development Tools', matches: /^(?:vs code|visual studio(?: code)?|eclipse(?: ide)?|bluej|sublime text)$/i },
  { label: 'Version Control and Collaboration', matches: /^(?:git|github|gitlab|jira|pull requests?)$/i },
  { label: 'Development Practices', matches: /^(?:agile|scrum|kanban|salesforce deployments?)$/i },
  { label: 'Testing and debugging', matches: /^(?:debugging|unit testing|regression testing|jest|vitest|playwright|cypress|selenium|pytest|junit|mocha|react testing library)$/i },
];
const categoryOrder = new Map(skillCategories.map(({ label }, index) => [label.toLowerCase(), index]));

export function defaultResumeSkillCategory(name: string): string | undefined {
  const technology = name.replace(/\s+(?:basics|fundamentals)$|\s*\((?:beginner|intermediate|advanced|expert)\)$/i, '');
  return skillCategories.find(({ matches }) => matches.test(technology))?.label;
}

export function uniqueResumeSkills<T extends ResumeSkill>(skills: T[]): T[] {
  const seen = new Set<string>();
  return skills.flatMap(skill => {
    const name = resumeText(skill.name);
    const key = comparison(jobKeywordSpellings(name)[0]);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const category = resumeSkillCategory(skill.category) || defaultResumeSkillCategory(name);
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
  const rank = (category: string) => category ? categoryOrder.get(category.toLowerCase()) ?? skillCategories.length : skillCategories.length + 1;
  return [...groups.values()].sort((a, b) => rank(a.category) - rank(b.category));
}
