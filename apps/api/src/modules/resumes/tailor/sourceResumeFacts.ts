import { containsJobKeyword, findJobKeywords, type CanonicalResume } from '@jobnavigator/shared';

const groupLabel = /^(?:skills|technical skills|core competencies|operating systems|programming languages|scripting(?: & web technologies)?|web technologies|backend(?: & databases)?|databases|tools(?: & platforms)?|cloud(?: & devops)?|devops|frameworks(?: & libraries)?|libraries|technology stack)$/i;
const educationHeading = /^(?:education|academic background|academic qualifications)$/i;
const certificationHeading = /^(?:certificates|certifications|activities|achievements|awards|honou?rs)$/i;
const summaryHeading = /^(?:(?:professional |career )?summary|(?:professional )?profile)(?:\s*:\s*(.*))?$/i;
const projectsHeading = /^(?:(?:academic|personal|selected|technical|professional|relevant|key|university)\s+)?projects?$/i;
const nextSection = /^(?:(?:professional |work )?experience|employment(?: history)?|languages|volunteer(?:ing| experience)?|references|interests)\s*:?$/i;

export const resumeSectionInstructions = 'Copy each named project under Projects, Academic Projects, Personal Projects, or a similar heading into projects, with its original name and any stated description, highlights, tools, and URL. Put academic degrees, diplomas, and schools in education. Put certificates and entries in Activities, Achievements, Awards, and Honors sections in certifications. Keep achievements listed under each job with that job. Copy the entry names and any stated issuer and date. Use an empty issuer when none is stated.';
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

function sectionOf(line: string) {
  if (summaryHeading.test(line.trim())) return 'summary';
  const heading = line.replace(/:\s*$/, '').trim();
  if (projectsHeading.test(heading)) return 'projects';
  if (educationHeading.test(heading)) return 'education';
  if (heading.split(/\s*(?:,\s*(?:and\b)?|&|\band\b)\s*/i).every(label => certificationHeading.test(label))) {
    return 'certifications';
  }
  if (nextSection.test(heading) || /^(?:technical |core )?(?:skills|competencies)\b/i.test(heading)) return 'other';
}

function resumeSections(resume: CanonicalResume, source: string) {
  const sections = { education: [] as string[], certifications: [] as string[], summary: [] as string[], projects: [] as string[] };
  let section: ReturnType<typeof sectionOf>;
  for (const line of source.split(/\r?\n/)) {
    const heading = sectionOf(line);
    if (heading) {
      section = heading;
      const inlineSummary = summaryHeading.exec(line.trim())?.[1];
      if (inlineSummary) sections.summary.push(inlineSummary);
    }
    else if (section && section !== 'other') sections[section].push(line);
  }
  const academicText = sections.education.join('\n');
  const certificationText = sections.certifications.join('\n');
  const appearsIn = (value: string, text: string) =>
    Boolean(value.trim()) && sourcePhrasePattern(value.normalize('NFKC')).test(text.normalize('NFKC'));

  const education: CanonicalResume['education'] = [];
  const certifications: CanonicalResume['certifications'] = [];
  const honors: CanonicalResume['certifications'] = [];
  for (const entry of resume.education) {
    const name = entry.degree.trim() || entry.institution.trim();
    if (appearsIn(name, certificationText) && !appearsIn(name, academicText)) {
      honors.push({ name, issuer: entry.degree.trim() ? entry.institution : '', date: entry.endDate, url: null });
    } else {
      education.push(entry);
    }
  }
  for (const cert of resume.certifications) {
    if (appearsIn(cert.name, certificationText)) {
      certifications.push(cert);
    } else if (!education.some(entry => appearsIn(entry.degree, cert.name) || appearsIn(cert.name, entry.institution))) {
      if (appearsIn(cert.name, academicText)) {
        education.push({ institution: cert.issuer, degree: cert.name, endDate: cert.date, highlights: [] });
      } else {
        certifications.push(cert);
      }
    }
  }
  return {
    basics: { ...resume.basics, summary: resume.basics.summary?.trim() || sections.summary.join(' ').trim() || undefined },
    education,
    projects: resume.projects.some(project => project.name.trim()) ? resume.projects : recoverProjects(sections.projects),
    certifications: [...certifications, ...honors.filter(honor => !certifications.some(cert => appearsIn(honor.name, cert.name)))],
  };
}

function recoverProjects(lines: string[]): CanonicalResume['projects'] {
  const projects: CanonicalResume['projects'] = [];
  const projectLines = lines.map(line => line.trim()).filter(Boolean);
  const bullet = /^[-*•▪‣]\s*/u;
  let current: CanonicalResume['projects'][number] | undefined;
  let inlineList = false;
  for (const [index, line] of projectLines.entries()) {
    const technologies = /^technologies\s*:\s*(.+)$/i.exec(line);
    if (technologies) {
      if (current) current.technologies = parts(technologies[1]);
      continue;
    }
    const isBullet = bullet.test(line);
    const titleAndDescription = /^([^:—–]{2,100})(?::\s+|\s+[—–]\s+)(.+)$/u.exec(line.replace(bullet, ''));
    if (titleAndDescription && (!current || inlineList || !isBullet)) {
      current = { name: titleAndDescription[1].trim(), description: titleAndDescription[2], highlights: [], technologies: [], url: null };
      inlineList = isBullet;
      projects.push(current);
    } else if (current && isBullet) {
      current.highlights.push(line.replace(bullet, ''));
    } else if (!isBullet && line.length <= 100 && !/[.!?]$/.test(line) && bullet.test(projectLines[index + 1] ?? '')) {
      current = { name: line, description: '', highlights: [], technologies: [], url: null };
      inlineList = false;
      projects.push(current);
    }
  }
  return projects;
}

export function suggestSourceSummary(resume: { experience: { title: string }[]; skills: { name: string }[] }, originalText?: string) {
  const inSource = (wording: string) => !originalText || sourcePhrasePattern(wording).test(originalText);
  const title = resume.experience.map(role => role.title.trim()).find(name => name && inSource(name));
  const skills = unique(resume.skills.map(skill => skill.name.trim()).filter(name => name && inSource(name))).slice(0, 3);
  return [title && `${title.replace(/\.$/, '')}.`, skills.length && `Skills include ${skills.join(', ')}.`].filter(Boolean).join(' ') || undefined;
}

function listedSkills(source: string) {
  let inSkills = false;
  const names: string[] = [];
  const categories = new Set<string>();
  for (const line of source.split(/\r?\n/)) {
    const [label, ...rest] = line.trim().split(':');
    if (/^(?:skills|technical skills|core competencies)$/i.test(label.trim())) inSkills = true;
    else if (sectionOf(line.trim())) inSkills = false;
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
        if (sectionOf(line.trim())) break;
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

  const sections = resumeSections(resume, sourceText ?? '');
  const inferred = [...experience, ...sections.projects].flatMap(item => item.technologies);
  const parsed = resume.skills.flatMap(({ name, category }) => {
    const [label, ...rest] = name.trim().split(':');
    if (category?.trim().toLowerCase() === name.trim().toLowerCase()) return [];
    return groupLabel.test(label) ? rest.join(':') : name;
  });
  const names = normalizeNames([...rawSkills.names, ...parsed, ...inferred]).filter(inSource);
  return { ...resume, ...sections, experience, skills: names.map(name => {
    const existing = resume.skills.find(skill => skill.name.toLowerCase() === name.toLowerCase());
    return { ...existing, name, level: undefined };
  }) };
}
