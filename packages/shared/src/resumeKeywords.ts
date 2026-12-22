import type { CanonicalResume } from './resumes';

type ResumeEvidenceFields = Pick<CanonicalResume, 'skills' | 'education' | 'languages'> & {
  basics: Pick<CanonicalResume['basics'], 'summary'>;
  experience: Array<Pick<CanonicalResume['experience'][number], 'title' | 'highlights' | 'technologies'> & {
    description?: string | null;
  }>;
  projects: Array<Pick<CanonicalResume['projects'][number], 'name' | 'highlights' | 'technologies'> & {
    description?: string | null;
  }>;
  certifications: Array<Pick<CanonicalResume['certifications'][number], 'name' | 'issuer'>>;
};

export interface KeywordEvidence {
  section: string;
  excerpt: string;
}

export interface JobKeywordCoverage {
  keywords: Array<{
    keyword: string;
    source: KeywordEvidence | null;
    draft: KeywordEvidence | null;
    priority?: JobKeywordPriority;
  }>;
}

export type JobKeywordPriority = 'Critical' | 'High' | 'Medium' | 'Low';

const skillNames = [
  'CSS', 'HTML', 'WordPress', 'SQL Server', 'Oracle', 'AJAX', 'Apache', 'IIS', 'Unix',
  'Accessibility', 'Accounts payable', 'Accounts receivable', 'Agile', 'Airflow', 'Angular', 'Ansible',
  'Artificial intelligence', 'Azure', 'Blender', 'Bookkeeping', 'Budgeting', 'C#', 'C++', 'Clinical documentation',
  'CNC', 'Compliance', 'Confluence', 'Contract negotiation', 'CPR', 'Customer success', 'Cypress', 'Data analysis',
  'Data engineering', 'Data modeling', 'Data science', 'Django', 'Docker', 'Elasticsearch', 'Excel',
  'Financial analysis', 'Financial reporting', 'Flask', 'Forecasting', 'GAAP', 'Git', 'GitHub', 'GitLab',
  'GraphQL', 'HIPAA', 'HubSpot', 'IFRS', 'Inventory management', 'Java', 'JavaScript', 'Jenkins', 'Jest', 'Jira',
  'Kafka', 'Kanban', 'Kotlin', 'Linux', 'Machine learning', 'MongoDB', 'MySQL',
  'Natural language processing', 'Next.js', 'Node.js', 'NoSQL', 'NumPy', 'Patient care', 'Payroll', 'PHP',
  'Playwright', 'Procurement', 'Product management', 'Project management', 'Python', 'PyTorch', 'QuickBooks',
  'React', 'Reconciliation', 'Redis', 'Regression testing', 'Risk management', 'Ruby', 'Rust', 'Salesforce',
  'SAP', 'Scrum', 'Selenium', 'Spark', 'SQL', 'Stakeholder management', 'Supply chain', 'Swift', 'Tableau',
  'TensorFlow', 'Terraform', 'TypeScript', 'Unit testing', 'User research', 'Visual design', 'Vue', 'WCAG',
  'DevOps', 'Apex', 'SOQL', 'Sales Cloud', 'Service Cloud', 'Experience Cloud', 'Data Cloud',
  'CPQ', 'Copado', 'Gearset', 'Nuxt', 'Spring', 'Rails', 'Laravel', 'TDD', 'BDD',
  'Pandas', 'Hadoop', 'dbt', 'RabbitMQ',
];

export const responsibilityTerms = [
  ['Web development', 'web developer', 'front-end developer', 'front-end development', 'develop websites', 'developed websites', 'web programming'],
  ['Website maintenance', 'maintain websites', 'maintain and modify websites', 'maintained websites', 'maintaining websites'],
  ['Troubleshooting', 'troubleshoot', 'troubleshot', 'debugging', 'debugged'],
  ['Performance optimization', 'website performance', 'site performance', 'technical performance', 'performance tuning'],
  ['Technical documentation', 'technical instructions', 'web programming documentation', 'run book documentation'],
  ['Relational databases', 'relational database', 'relational database systems'],
  ['Cross-browser compatibility', 'compatibility against multiple web browsers', 'cross-browser testing'],
  ['Search engine optimization', 'SEO'],
  ['Problem solving', 'problem resolution', 'problem-solving'],
  ['Software development life cycle', 'SDLC', 'development life cycle'],
  ['Data validation', 'validate data', 'validating data'],
  ['Process improvement', 'improve processes', 'improving processes'],
  ['Customer service', 'customer support'],
  ['Quality assurance', 'QA'],
];

const equivalents = [
  ...responsibilityTerms,
  ['Testing', 'tested', 'tests'],
  ['Microsoft Access', 'Microsoft Access Database'],
  ['AWS', 'Amazon Web Services'],
  ['ETL', 'extract transform load'],
  ['CI/CD', 'continuous integration and delivery', 'continuous integration and deployment'],
  ['CRM', 'customer relationship management'],
  ['Electronic health records', 'EHR'],
  ['Express.js', 'Express JS'],
  ['Google Cloud', 'GCP', 'Google Cloud Platform'],
  ['Go', 'Golang', 'Go programming', 'Go language'],
  ['Kubernetes', 'K8s'],
  ['Lightning Web Components', 'LWC'],
  ['Microservices', 'Microservice'],
  ['Microsoft Power BI', 'Power BI'],
  ['.NET', 'dotnet'],
  ['PostgreSQL', 'Postgres'],
  ['REST API', 'REST APIs', 'RESTful API', 'RESTful APIs'],
  ['SOAP API', 'SOAP APIs'],
  ['Salesforce Flow', 'Salesforce Flows', 'Flow Builder'],
  ['Security clearance', 'security-cleared'],
  ['UX design', 'user experience design'],
];

function key(text: string): string {
  return (
    text.normalize('NFKC').toLowerCase()
      .match(/\.net(?![\p{L}\p{N}])|[a-z]\+\+|[a-z]#|[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? []
  ).join(' ');
}

const keywords = [...skillNames.map(name => [name]), ...equivalents].map(aliases => ({
  label: aliases[0],
  aliases: aliases.map(key),
}));
const knownKeywords = new Map(keywords.flatMap(keyword => keyword.aliases.map(alias => [alias, keyword] as const)));

export function jobKeywordSpellings(keyword: string): string[] {
  const normalized = key(keyword);
  const direct = knownKeywords.get(normalized)?.label;
  if (direct) return equivalents.find(aliases => aliases[0] === direct) ?? [direct];
  const pair = /^(.+?)\s*\(([^()]+)\)$/.exec(keyword.trim());
  if (pair) {
    const first = knownKeywords.get(key(pair[1]));
    const second = knownKeywords.get(key(pair[2]));
    if (first && first === second) return equivalents.find(aliases => aliases[0] === first.label) ?? [first.label];
  }
  return [keyword];
}
const ambiguousHints = new Set(['c', 'r', 'ai', 'go', 'rest', 'skills', 'experience', 'work', 'role', 'team']);

function matchKey(textKey: string, keywordKey: string): boolean {
  return Boolean(keywordKey) && (textKey === keywordKey || (' ' + textKey + ' ').includes(' ' + keywordKey + ' '));
}

const noPriorExperience = /\b(?:no(?: (?:prior |professional |hands on )?(?:experience|knowledge|familiarity)(?: with| in| of)?)?|never (?:used|worked with)|unfamiliar with|not familiar with|without(?: experience (?:with|in))?) $/;
const noExperienceStated = /^ (?:no experience|not used|never used)(?: |$)/;

function hasKeyword(textKey: string, keyword: string, requireEvidence = false): boolean {
  const keywordKey = key(keyword);
  const aliases = knownKeywords.get(keywordKey)?.aliases ?? [keywordKey];
  return aliases.some(alias => {
    if (alias === 'go') return textKey === 'go';
    if (!requireEvidence) return matchKey(textKey, alias);

    const wrappedText = ' ' + textKey + ' ';
    const term = ' ' + alias + ' ';
    let position = wrappedText.indexOf(term);
    while (position !== -1) {
      const before = wrappedText.slice(Math.max(0, position - 60), position + 1);
      const after = wrappedText.slice(position + term.length - 1);
      if (!noPriorExperience.test(before) && !noExperienceStated.test(after)) return true;
      position = wrappedText.indexOf(term, position + term.length - 1);
    }
    return false;
  });
}

export function containsJobKeyword(text: string, keyword: string, requireEvidence = false): boolean {
  return hasKeyword(key(text), keyword, requireEvidence);
}

// Reuse the normalized text for all terms. A negation must not carry across sentences.
export function keywordEvidenceIn(text: string) {
  const passages = text.split(/[\r\n]+|(?<=[.!?])\s+/).map(key).filter(Boolean);
  return (term: string) => passages.some(passage => hasKeyword(passage, term, true));
}

/** Older imports lost the line breaks around section headings. Leave the stored JD intact. */
export function postingSections(description: string) {
  return description.replace(
    /\b(what you bring|what you['’]ll do|what we offer|nice[- ]to[- ]haves?|must[- ]haves?|preferred (?:qualifications|skills)|required (?:skills(?:\s*\/\s*experience)?|qualifications)|minimum qualifications|key responsibilities|job requirements)\b[ \t]*:?[ \t]*/gi,
    (_, heading: string) => '\n' + heading.replace(/-/g, ' ') + ':\n',
  ).replace(/[ \t]+(?=(?:job type|type|pay|work location|compensation):)/gi, '\n');
}

// Structured posting lists can introduce terminology outside the synonym index.
export function postingSkillLists(description: string) {
  const lists: { label: string; names: string[] }[] = [];
  for (const line of description.split(/[\r\n;]/)) {
    const match = /^\s*[-•*]?\s*([^:]{1,60}):\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const label = match[1].trim();
    if (!label || /^(?:job |work |office )?(?:locations?|addresses?|salary|pay|benefits|compensation|responsibilities|contact|hours|schedule|dates?|type|title|company|department|employment type|apply|about us)\b/i.test(label)) continue;
    const values = match[2].replace(/\.$/, '');
    if (/https?:|@|[.!?]\s/.test(values)) continue;
    const names = values.split(/[,|•·]|\s+(?:and|or)\s+/i).map(name => name.trim())
      .filter(name => name && name.length <= 80 && name.split(/\s+/).length <= 4 && /\p{L}/u.test(name));
    const generic = /^(?:(?:required|preferred|technical|core|desired|key)\s+)?(?:skills?|tools?|technologies|requirements?|qualifications?|experience|stack)$|^(?:required|preferred|nice to have|must have|optional)$/i.test(label);
    if (names.length && (generic || names.length >= 2)) lists.push({ label: generic ? '' : label, names });
  }
  return lists;
}

export function findJobKeywords(description: string, hints: string[] = []): string[] {
  const descriptionKey = key(description);
  const detected = keywords.filter(keyword => hasKeyword(descriptionKey, keyword.label)).map(keyword => keyword.label);
  // A posting can share the "APIs" suffix between protocols. Avoid matching
  // everyday words such as "rest of the team" or "cash flow".
  if (!detected.includes('REST API') && /\bREST\b/.test(description)) detected.push('REST');
  if (!detected.includes('SOAP API') && /\bSOAP\b/.test(description)) detected.push('SOAP');
  if (!detected.includes('Artificial intelligence') && /\bAI\b/.test(description)) detected.push('AI');
  if (!detected.includes('Express.js') && /\bExpress\b/.test(description) && detected.includes('Node.js')) detected.push('Express');
  if (!detected.includes('Salesforce Flow') && detected.includes('Salesforce')) {
    if (/\bFlow\b/.test(description)) detected.push('Flow');
    else if (/\bFlows\b/.test(description)) detected.push('Flows');
  }
  for (const hint of [...hints, ...postingSkillLists(description).flatMap(list => list.names)]) {
    const trimmed = hint.trim();
    const hintKey = key(trimmed);
    if (!trimmed || trimmed.length > 80 || ambiguousHints.has(hintKey)) continue;
    const label = knownKeywords.get(hintKey)?.label ?? trimmed;
    if (hasKeyword(descriptionKey, label)) detected.push(label);
  }
  return [...new Map(detected.reverse().map(label => [key(label), label])).values()]
    .sort((left, right) => left.localeCompare(right));
}

const priorities: JobKeywordPriority[] = ['Critical', 'High', 'Medium', 'Low'];
const priorityCues = [
  /\b(?:required|mandatory|must haves?|must possess|minimum qualifications?|essential|what you bring)\b/i,
  /\b(?:preferred|strongly desired|highly desirable)\b/i,
  /\b(?:responsibilities|duties|qualifications|requirements)\b/i,
  /\b(?:nice to haves?|bonus|optional|a plus|an asset)\b/i,
];

export function classifyJobKeywords(description: string, terms: string[], required: string[] = []) {
  let section = -1;
  // Imported listings often flatten every heading onto a single line.
  const alternatives = description.match(/\(any language\b[^)]*\)/gi) ?? [];
  const passages = postingSections(description).split(/\r?\n/).flatMap(line => {
    const [heading, content] = line.trim().replace(/^[-•*]\s*/, '').split(/:(.*)/s);
    const headingPriority = priorityCues.findIndex(cue => cue.test(heading));
    if (/^required skills\s*\/\s*experience$/i.test(heading.trim())) {
      section = headingPriority;
      line = content ?? '';
    } else if (/^[\p{L}\s'’-]{1,60}$/u.test(heading.trim()) && (content !== undefined ||
      /^(?:required skills|required qualifications|requirements|minimum qualifications|preferred skills|preferred qualifications|nice to have|responsibilities|duties)$/i.test(heading))) {
      if (headingPriority !== -1 || /^(?:what we offer|what you['’]ll do|type|pay|work location|benefits|about us)$/i.test(heading)) {
        section = headingPriority;
      }
      line = content ?? '';
    }
    return line.split(/;|(?<=[.!?])\s+/).map(text => {
      const cue = priorityCues.findIndex(pattern => pattern.test(text));
      return { text: key(text), priority: cue === -1 ? (section === -1 ? 2 : section) : cue };
    });
  });
  return new Map(terms.map(term => {
    const matches = passages.filter(passage => hasKeyword(passage.text, term));
    // A language listed as one of several examples is not individually mandatory.
    if (alternatives.some(group => containsJobKeyword(group, term))
        && !containsJobKeyword(description.replace(/\(any language\b[^)]*\)/gi, ''), term)) {
      return [term, 'High'] as const;
    }
    const core = matches.filter(passage => passage.priority === 0 || passage.priority === 2);
    const optional = matches.length > 0 && !core.length;
    const priority = !optional && required.some(hint => containsJobKeyword(hint, term))
      ? 0 : (optional ? matches : core).reduce((best, passage) => Math.min(best, passage.priority), matches.length ? 3 : 2);
    return [term, priorities[priority]] as const;
  }));
}

function evidenceFields(resume: ResumeEvidenceFields): Array<{ section: string; value: string }> {
  const fields: Array<{ section: string; value: string }> = [];
  const add = (section: string, ...values: Array<string | null | undefined>) => {
    for (const value of values) {
      if (value?.trim()) fields.push({ section, value });
    }
  };
  add('Skills', ...resume.skills.map(skill => skill.name));
  for (const job of resume.experience) {
    add('Work Experience', job.title, job.description, ...job.highlights, ...job.technologies);
  }
  for (const project of resume.projects) {
    add('Projects', project.name, project.description, ...project.highlights, ...project.technologies);
  }
  for (const education of resume.education) {
    add('Education', education.degree, education.fieldOfStudy, ...education.highlights);
  }
  for (const certification of resume.certifications) add('Certifications', certification.name, certification.issuer);
  add('Languages', ...resume.languages.map(language => language.language));
  add('Professional Summary', resume.basics.summary);
  return fields;
}

export function resumeKeywordEvidence(resume: ResumeEvidenceFields, terms: string[]): Map<string, KeywordEvidence> {
  const fields = evidenceFields(resume).map(field => ({ ...field, normalized: key(field.value) }));
  const evidence = new Map<string, KeywordEvidence>();
  for (const term of terms) {
    const field = fields.find(field => hasKeyword(field.normalized, term, true));
    if (field) evidence.set(term, { section: field.section, excerpt: field.value.trim().slice(0, 200) });
  }
  return evidence;
}

/** Compare literal job terms against the original and the visible resume, excluding proposed alternatives. */
export function auditJobKeywordCoverage(
  terms: string[],
  original: ResumeEvidenceFields,
  draft: ResumeEvidenceFields,
  originalText?: string,
): JobKeywordCoverage {
  const sourceEvidence = resumeKeywordEvidence(original, terms);
  const draftEvidence = resumeKeywordEvidence(draft, terms);
  const uploadLines = originalText?.split(/\r?\n/).filter(Boolean).map(line => ({ line, normalized: key(line) })) ?? [];
  const uploadKey = originalText ? key(originalText) : null;
  return {
    keywords: terms.map(keyword => {
      let source = sourceEvidence.get(keyword) ?? null;
      if (uploadKey) {
        // The parser can omit a line of text or introduce a term absent from the upload.
        const line = uploadLines.find(line => hasKeyword(line.normalized, keyword, true));
        if (!line && !hasKeyword(uploadKey, keyword, true)) source = null;
        else if (!source) source = { section: 'Original document', excerpt: line?.line.trim().slice(0, 200) ?? keyword };
      }
      return { keyword, source, draft: draftEvidence.get(keyword) ?? null };
    }),
  };
}
