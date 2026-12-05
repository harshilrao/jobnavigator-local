import { containsJobKeyword, findJobKeywords, jobKeywordSpellings, type CanonicalResume } from '@jobnavigator/shared';

const groupLabel = /^(?:skills|technical skills|core competencies|operating systems|programming languages|scripting(?: & web technologies)?|web technologies|backend(?: & databases)?|databases|tools(?: & platforms)?|cloud(?: & devops)?|devops|frameworks(?: & libraries)?|libraries|technology stack)$/i;
const educationHeading = /^(?:education|academic background|academic qualifications)$/i;
const certificationHeading = /^(?:certificates|certifications|activities|achievements|awards|honou?rs|recognition)$/i;
const recognitionHeading = /^(?:achievements|awards|honou?rs|recognition)$/i;
const summaryHeading = /^(?:(?:professional |career )?summary|(?:professional )?profile)(?:\s*:\s*(.*))?$/i;
const projectsHeading = /^(?:(?:academic|personal|selected|technical|professional|relevant|key|university)\s+)?projects?$/i;
const nextSection = /^(?:(?:(?:professional|work|relevant|employment|career) )?experience|employment(?: history)?|languages|volunteer(?:ing| experience)?|references|interests)\s*:?$/i;

export const resumeSectionInstructions = 'Transcribe responsibilities, bullets, and languages in their original order and wording. Copy the professional headline when explicitly shown. Copy the full hyperlink destinations, including URLs appended to PDF lines by annotation extraction. Copy each named project with its documented functionality, implementation, tools and URL. Preserve every institution, including entries without a named degree. Keep institution, degree, field of study, location and dates separate. Put credentials in certifications and awards or recognition in awards. Keep job achievements under the role where they are documented. Copy entry names and any stated issuer and date.';
const technologyHints = [
  'Apex', 'Apex test classes', 'Bash', 'Batch Apex', 'CSS', 'Dart', 'Debugging', 'FastAPI', 'Flutter', 'HTML',
  'Lightning Web Components', 'LWC', 'macOS', 'PowerShell', 'Pull requests', 'React Native', 'Salesforce deployments',
  'Snowflake', 'SOQL', 'Ubuntu', 'Windows', 'Windows Server',
];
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
const unique = (names: string[]) => [...new Map(names.map(name =>
  [jobKeywordSpellings(name)[0].toLowerCase(), name] as const,
).reverse()).values()].reverse();

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function retainDatePrecision<T extends string | null | undefined>(date: T, source?: string): T | string {
  const parsed = /^(\d{4})-(\d{2})-01$/.exec(date ?? '');
  if (!source || !parsed || !months[Number(parsed[2]) - 1] || source.includes(parsed[0])) return date;
  const year = parsed[1];
  const month = months[Number(parsed[2]) - 1];
  if (new RegExp(`\\b(?:\\d{1,2}\\s+${month}[a-z]*\\s+${year}|${month}[a-z]*\\s+\\d{1,2},?\\s+${year})\\b`, 'i').test(source)) return date;
  return new RegExp(`\\b${month}[a-z]*\\s+${year}\\b`, 'i').test(source) ? `${year}-${parsed[2]}` : date;
}

function sectionOf(line: string) {
  if (summaryHeading.test(line.trim())) return 'summary';
  const heading = line.replace(/:\s*$/, '').trim();
  if (projectsHeading.test(heading)) return 'projects';
  if (educationHeading.test(heading)) return 'education';
  const labels = heading.split(/\s*(?:,\s*(?:and\b)?|&|\band\b)\s*/i);
  if (labels.every(label => recognitionHeading.test(label))) return 'awards';
  if (labels.every(label => certificationHeading.test(label))) return 'certifications';
  if (nextSection.test(heading) || /^(?:technical |core )?(?:skills|competencies)\b/i.test(heading)) return 'other';
}

function resumeSections(resume: CanonicalResume, source: string) {
  const sections = { education: [] as string[], certifications: [] as string[], awards: [] as string[], summary: [] as string[], projects: [] as string[] };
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
  const awardText = sections.awards.join('\n');
  const certificationText = [...sections.certifications, ...sections.awards].join('\n');
  const appearsIn = (value: string, text: string) =>
    Boolean(value.trim()) && sourcePhrasePattern(value.normalize('NFKC')).test(text.normalize('NFKC'));
  const documentedUrl = (url?: string | null) =>
    url && /^https?:\/\//i.test(url) && (!source || source.includes(url)) ? url : null;

  const education: CanonicalResume['education'] = [];
  const certifications: CanonicalResume['certifications'] = [];
  const honors = (resume.awards ?? []).filter(entry => !source || appearsIn(entry.name, source));
  for (const entry of resume.education) {
    const name = entry.degree.trim() || entry.institution.trim();
    if (appearsIn(name, certificationText) && !appearsIn(name, academicText)) {
      honors.push({ name, issuer: entry.degree.trim() ? entry.institution : '', date: entry.endDate, url: null });
    } else {
      education.push(entry);
    }
  }
  for (const cert of resume.certifications) {
    if (source && !appearsIn(cert.name, source)) continue;
    if (appearsIn(cert.name, awardText) ||
      (appearsIn(cert.name, certificationText) && /\b(?:hackathon|award|winner|finalist|recognition|honou?r|prize|dean)\b/i.test(cert.name))) {
      if (!honors.some(honor => appearsIn(honor.name, cert.name))) honors.push(cert);
    } else if (appearsIn(cert.name, certificationText)) {
      certifications.push(cert);
    } else if (!education.some(entry => appearsIn(entry.degree, cert.name) || appearsIn(cert.name, entry.institution))) {
      if (appearsIn(cert.name, academicText)) {
        education.push({ institution: cert.issuer, degree: cert.name, endDate: cert.date, highlights: [] });
      } else {
        certifications.push(cert);
      }
    }
  }
  for (const [index, line] of sections.awards.entries()) {
    const name = line.trim();
    if (!/\b(?:hackathon|award|winner|finalist|honou?rs|prize|dean)\b/i.test(name) ||
      honors.some(honor => appearsIn(honor.name, name) || appearsIn(name, honor.name))) continue;
    const [issuer, date] = (sections.awards[index + 1] ?? '').split(/\s+\/\s+/);
    honors.push({ name, issuer: date ? issuer.trim() : '', date: date?.trim() });
  }
  const institutions = sections.education.flatMap((line, index) => {
    const schoolPattern = /^\s*(?:[-•]\s*)?((?:[\p{L}\p{N}.'’&-]+\s+){0,8}(?:college|university|polytechnic|institute)(?:\s+of\s+[\p{L}][\p{L} &'’.-]{1,60})?)(?=\s*[,|–—]|\s*$)/iu;
    const institution = schoolPattern.exec(line)?.[1]
      ?? line.split(',').slice(1).map(part => schoolPattern.exec(part)?.[1]).find(Boolean);
    if (!institution || /^(?:college|university|polytechnic|institute)$/i.test(institution)
      || /\b(?:at|from|diploma|bachelor|master|degree|certificate)\b/i.test(institution)) return [];
    return [{ institution, index }];
  });
  for (const [index, entry] of education.entries()) {
    if (!entry.degree.trim() || (entry.institution.trim() && !appearsIn(entry.degree, entry.institution))) continue;
    const credential = [entry.degree, entry.fieldOfStudy].filter(Boolean).join(' in ');
    const lines = sections.education.flatMap((line, position) =>
      appearsIn(credential, line) || appearsIn(entry.institution, line) ? [position] : []);
    const exact = lines.length === 1 ? institutions.find(school => school.index === lines[0]) : undefined;
    const nearby = lines.length === 1
      ? institutions.filter(school => Math.abs(school.index - lines[0]) <= 1)
      : [];
    const match = exact ?? (nearby.length === 1 ? nearby[0] : undefined);
    if (match) education[index] = { ...entry, institution: match.institution };
  }
  for (const { institution, index } of institutions) {
    if (!education.some(entry => appearsIn(institution, entry.institution))) {
      const heading = sections.education[index].slice(0, sections.education[index].lastIndexOf(institution)).replace(/[,|–—\s]+$/, '').trim();
      const [degree, fieldOfStudy] = heading.split(/\s+in\s+/i, 2);
      const [location, range] = (sections.education[index + 1] ?? '').split(/\s+\/\s+/, 2);
      const [startDate, endDate] = range?.split(/\s+[-–—]\s+/, 2) ?? [];
      education.push({
        institution, degree, fieldOfStudy,
        location: range ? location.trim() : undefined, startDate, endDate, highlights: [],
      });
    }
  }
  const projects = resume.projects.some(project => project.name.trim()) ? resume.projects : recoverProjects(sections.projects);
  const projectLinks = projects.map(project => {
    const url = documentedUrl(project.url);
    const index = sections.projects.findIndex(line => sourcePhrasePattern(project.name).test(line));
    if (url || index === -1) return { ...project, url };
    const nextProject = sections.projects.findIndex((line, lineIndex) => lineIndex > index &&
      projects.some(other => other !== project && sourcePhrasePattern(other.name).test(line)));
    const nearby = sections.projects.slice(index, Math.min(index + 3, nextProject === -1 ? sections.projects.length : nextProject));
    const urls = nearby.join(' ').match(/https?:\/\/[^\s<>]+/gi) ?? [];
    return { ...project, url: urls.length === 1 ? urls[0] : null };
  });
  const contactLines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 12);
  const contact = contactLines.join('\n');
  const emails = [...new Set(contact.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [])];
  const nameLine = contactLines.findIndex(line => line.toLowerCase() === resume.basics.name.trim().toLowerCase());
  const headlineLine = nameLine >= 0 ? contactLines[nameLine + 1] : undefined;
  const headline = headlineLine && headlineLine.length < 80 && !/[@.!?]|https?:\/\//i.test(headlineLine)
    && /\b(?:developer|engineer|analyst|consultant|specialist|designer|manager|architect|administrator)\b/i.test(headlineLine)
    ? headlineLine : undefined;
  return {
    basics: {
      ...resume.basics,
      email: emails.length === 1 ? emails[0] : resume.basics.email,
      headline: resume.basics.headline && (!source || appearsIn(resume.basics.headline, contact)) ? resume.basics.headline : headline,
      linkedin: documentedUrl(resume.basics.linkedin) || contact.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s<>]+/i)?.[0] || null,
      github: documentedUrl(resume.basics.github) || contact.match(/https?:\/\/(?:www\.)?github\.com\/[\w-]+(?=\s|$)/i)?.[0] || null,
      website: documentedUrl(resume.basics.website),
      summary: sections.summary.map(line => line.trim()).filter(Boolean).join(' ') || resume.basics.summary?.trim() || undefined,
    },
    education,
    projects: projectLinks,
    certifications,
    awards: honors,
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
  if (title && skills.length) return `Professional experience includes work as ${/^[aeiou]/i.test(title) ? 'an' : 'a'} ${title.replace(/\.$/, '')}. Technical skills include ${skills.join(', ')}.`;
  return skills.length ? `Skills include ${skills.join(', ')}.` : undefined;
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
  const experienceHeading = /^(?:(?:professional|work)\s+)?experience\s*:?\s*$/im.exec(sourceText ?? '');
  const experienceText = experienceHeading && sourceText
    ? sourceText.slice(experienceHeading.index + experienceHeading[0].length)
    : sourceText;
  const companyMatches = resume.experience.map(role => experienceText && role.company.trim()
    ? sourcePhrasePattern(role.company.normalize('NFKC')).exec(experienceText)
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

  const sourceLines = (experienceText ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const experience = resume.experience.map((role, index) => {
    const companyMatch = companyMatches[index];
    // A labelled role followed by a continuous bullet list has an unambiguous source order.
    const headings = sourceLines.flatMap((line, lineIndex) => {
      const fields = line.toLowerCase().split(/\s+\|\s+/);
      return fields.includes(role.company.toLowerCase()) && fields.includes(role.title.toLowerCase()) ? [lineIndex] : [];
    });
    const bullets: string[] = [];
    let documentedPeriod: { location: string; startDate: string; endDate: string; current: boolean } | undefined;
    if (headings.length === 1) {
      let at = headings[0] + 1;
      if (sourceLines[at]?.includes('|') && /\b(?:19|20)\d{2}\b/.test(sourceLines[at])) {
        const period = /^([^|]+)\s*\|\s*([A-Za-z]+ \d{4}|\d{4})\s+[-–—]\s+([A-Za-z]+ \d{4}|\d{4}|present|current)$/i.exec(sourceLines[at]);
        if (period) {
          const date = (value: string) => {
            const [month, year] = value.split(' ');
            if (!year) return value;
            const index = months.findIndex(name => month.toLowerCase().startsWith(name.toLowerCase()));
            return index < 0 ? value : year + '-' + String(index + 1).padStart(2, '0');
          };
          documentedPeriod = { location: period[1].trim(), startDate: date(period[2]), endDate: date(period[3]), current: /^(present|current)$/i.test(period[3]) };
        }
        at++;
      }
      while (/^[-•▪‣]\s+/.test(sourceLines[at] ?? '')) {
        bullets.push(sourceLines[at++].replace(/^[-•▪‣]\s+/, ''));
      }
      // Mixed layouts and wrapped PDF lines still need the parser's complete entry.
      const next = sourceLines[at];
      if (next && !sectionOf(next) && !next.includes(' | ')) bullets.length = 0;
    }
    const roleEvidence: string[] = [];
    if (companyMatch && experienceText && roleCount.get(role.company.toLowerCase()) === 1) {
      const end = Math.min(experienceText.length, ...companyMatches.flatMap(match =>
        match && match.index > companyMatch.index ? [experienceText.lastIndexOf('\n', match.index) + 1] : [],
      ));
      for (const line of experienceText.slice(companyMatch.index + companyMatch[0].length, end).split(/\r?\n/).slice(0, 15)) {
        if (sectionOf(line.trim())) break;
        roleEvidence.push(line);
      }
    } else {
      roleEvidence.push(role.description ?? '', ...role.highlights);
    }
    const declared = roleEvidence.flatMap(line => /^(?:technologies|tech stack|tools)\s*:\s*(.+)$/i.exec(line.trim())?.[1] ?? []);
    const roleTechnologies = normalizeNames([
      ...role.technologies.flatMap(parts).filter(name => inSource(name) && (!sourceText || roleEvidence.some(text => containsJobKeyword(text, name, true)))),
      ...roleEvidence.flatMap(text => findJobKeywords(text, technologyHints).filter(name => technologies.has(name)
        && containsJobKeyword(text, name, true))),
      ...declared,
    ]).filter(inSource);
    return {
      ...role,
      highlights: bullets.length ? bullets : role.highlights,
      company: companyMatch?.[0].replace(/\s+/g, ' ') ?? role.company,
      startDate: retainDatePrecision(role.startDate, sourceText),
      endDate: retainDatePrecision(role.endDate, sourceText),
      ...documentedPeriod,
      technologies: roleTechnologies,
    };
  });

  const sections = resumeSections(resume, sourceText ?? '');
  const inferred = [...experience, ...sections.projects].flatMap(item => item.technologies);
  const parsed = resume.skills.flatMap(({ name, category }) => {
    const [label, ...rest] = name.trim().split(':');
    if (category?.trim().toLowerCase() === name.trim().toLowerCase()) return [];
    return groupLabel.test(label) ? rest.join(':') : name;
  });
  const qualifiedNames = rawSkills.names.filter(name => /\s+(?:fundamentals|basics)$/i.test(name));
  const names = normalizeNames([...rawSkills.names, ...parsed, ...inferred]).filter(name => {
    if (!inSource(name)) return false;
    const qualified = qualifiedNames.find(term => term.replace(/\s+(?:fundamentals|basics)$/i, '').toLowerCase() === name.toLowerCase());
    return !qualified || !sourceText || sourcePhrasePattern(name).test(
      sourceText.replace(new RegExp(sourcePhrasePattern(qualified).source, 'giu'), ''),
    );
  });
  return {
    ...resume, ...sections, experience,
    education: sections.education.map(entry => ({
      ...entry, startDate: retainDatePrecision(entry.startDate, sourceText), endDate: retainDatePrecision(entry.endDate, sourceText),
    })),
    awards: sections.awards.map(entry => ({ ...entry, date: retainDatePrecision(entry.date, sourceText) })),
    skills: names.map(name => {
      const existing = resume.skills.find(skill => skill.name.toLowerCase() === name.toLowerCase());
      return { ...existing, name, level: undefined };
    }),
  };
}
