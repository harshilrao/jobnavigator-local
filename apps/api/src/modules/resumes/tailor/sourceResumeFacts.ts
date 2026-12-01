import { containsJobKeyword, findJobKeywords, type CanonicalResume } from '@jobnavigator/shared';

const groupLabel = /^(?:skills|technical skills|core competencies|operating systems|programming languages|scripting(?: & web technologies)?|web technologies|backend(?: & databases)?|databases|tools(?: & platforms)?|cloud(?: & devops)?|devops|frameworks(?: & libraries)?|libraries|technology stack)$/i;
const nextSection = /^(?:(?:professional |work )?experience|employment(?: history)?|education|projects|certifications|languages|(?:professional )?summary|awards)\s*:?$/i;
const technologyHints = ['Bash', 'Dart', 'FastAPI', 'Flutter', 'HTML', 'CSS', 'macOS', 'PowerShell', 'React Native', 'Snowflake', 'Ubuntu', 'Windows', 'Windows Server'];
const technologies = new Set([
  ...findJobKeywords('Airflow Angular Ansible AWS Azure Blender C# C++ CI/CD CNC Confluence Cypress Django Docker Elasticsearch ETL Excel Flask Git GitHub GitLab Google Cloud GraphQL Java JavaScript Jenkins Jest Jira Kafka Kotlin Kubernetes Linux MongoDB MySQL Next.js Node.js NoSQL NumPy .NET PHP Playwright PostgreSQL Power BI Python PyTorch QuickBooks React Redis REST API Ruby Rust Salesforce SAP Selenium Spark SQL Swift Tableau TensorFlow Terraform TypeScript Vue'),
  ...technologyHints,
]);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function sourcePhrasePattern(phrase: string): RegExp {
  const literal = phrase.trim().split(/\s+/).map(escapeRegExp).join('\\s+');
  return new RegExp('(?<![\\p{L}\\p{N}_@])' + literal + '(?![\\p{L}\\p{N}_@])', 'iu');
}

const parts = (text: string) => text.split(/[,;|•·\n]+/).map(part => part.trim()).filter(Boolean);
const unique = (names: string[]) => Array.from(new Map(names.map(name => [name.toLowerCase(), name])).values());

function listedSkills(source: string) {
  let inSkills = false;
  const names: string[] = [];
  const categories = new Set<string>();
  for (const line of source.split(/\r?\n/)) {
    const [label, ...rest] = line.trim().split(':');
    if (/^(?:skills|technical skills|core competencies)$/i.test(label.trim())) inSkills = true;
    else if (nextSection.test(line.trim())) inSkills = false;
    if (rest.length && (groupLabel.test(label.trim()) || inSkills)) {
      categories.add(label.trim().toLowerCase());
      names.push(...parts(rest.join(':')));
    } else if (inSkills && !groupLabel.test(line.trim())) {
      names.push(...parts(line.replace(/^\s*[-•]\s*/, '')));
    }
  }
  return { names, categories };
}

/** Recover literal skills and retain role-specific technologies from the source evidence. */
export function sourceResumeFacts(resume: CanonicalResume, source?: string): CanonicalResume {
  const sourceText = source?.normalize('NFKC');
  const companyMatches = resume.experience.map(role => sourceText && role.company.trim()
    ? sourcePhrasePattern(role.company.normalize('NFKC')).exec(sourceText)
    : null);
  const roleCount = new Map<string, number>();
  for (const role of resume.experience) {
    const key = role.company.toLowerCase();
    roleCount.set(key, (roleCount.get(key) ?? 0) + 1);
  }
  const rawSkills = listedSkills(sourceText ?? '');
  const normalizeNames = (names: string[]) => unique(names.flatMap(parts)
    .map(name => name.replace(/\s*\((?:beginner|intermediate|advanced|expert)\)$/i, ''))
    .filter(name => name && name.length <= 80 && !groupLabel.test(name) && !rawSkills.categories.has(name.toLowerCase())));
  const inSource = (name: string) => !sourceText || containsJobKeyword(sourceText, name, true);

  const experience = resume.experience.map((role, index) => {
    const companyMatch = companyMatches[index];
    const roleEvidence = [role.description ?? '', ...role.highlights];
    if (companyMatch && sourceText && roleCount.get(role.company.toLowerCase()) === 1) {
      const end = Math.min(sourceText.length, ...companyMatches.flatMap(match =>
        match && match.index > companyMatch.index ? [sourceText.lastIndexOf('\n', match.index) + 1] : [],
      ));
      for (const line of sourceText.slice(companyMatch.index + companyMatch[0].length, end).split(/\r?\n/).slice(0, 15)) {
        if (nextSection.test(line.trim()) || /^(?:technical )?skills(?:\s*:|\s*$)/i.test(line.trim())) break;
        roleEvidence.push(line);
      }
    }
    const declared = roleEvidence.flatMap(line => /^(?:technologies|tech stack|tools)\s*:\s*(.+)$/i.exec(line.trim())?.[1] ?? []);
    const roleTechnologies = normalizeNames([
      ...role.technologies.flatMap(parts).filter(name => inSource(name) && (!sourceText || roleEvidence.some(text => containsJobKeyword(text, name, true)))),
      ...roleEvidence.flatMap(text => findJobKeywords(text, technologyHints).filter(name => technologies.has(name)
        && containsJobKeyword(text, name, true))),
      ...declared,
    ]).filter(inSource);
    return { ...role, company: companyMatch?.[0].replace(/\s+/g, ' ') ?? role.company, technologies: roleTechnologies };
  });

  const inferred = [...experience, ...resume.projects].flatMap(item => item.technologies);
  const parsed = resume.skills.flatMap(({ name, category }) => {
    const [label, ...rest] = name.trim().split(':');
    if (category?.trim().toLowerCase() === name.trim().toLowerCase()) return [];
    return groupLabel.test(label) ? rest.join(':') : name;
  });
  const names = normalizeNames([...rawSkills.names, ...parsed, ...inferred]).filter(inSource);
  return { ...resume, experience, skills: names.map(name => {
    const existing = resume.skills.find(skill => skill.name.toLowerCase() === name.toLowerCase());
    return { ...existing, name, level: undefined };
  }) };
}
