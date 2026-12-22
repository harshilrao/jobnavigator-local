import { containsJobKeyword, findJobKeywords, jobKeywordSpellings, normalizeResumeEducation, resumeText, uniqueResumeSkills, type CanonicalResume } from '@jobnavigator/shared';

const skillsHeading = /^(?:(?:technical |technology |professional |core )?skills(?:\s+(?:&|and)\s+tools)?|(?:technical |core )?competencies|technical (?:proficiencies|expertise))$/i;
const groupLabel = /^(?:operating systems|(?:programming|query) languages|scripting(?: & web technologies)?|web technologies|back[ -]?end(?: & databases)?|front[ -]?end|databases|tools(?: & platforms)?|cloud(?: & devops)?|devops|frameworks(?: & libraries)?|libraries|tech(?:nology)? stack)$/i;
const educationHeading = /^(?:education|academic background|academic qualifications)$/i;
const certificationHeading = /^(?:certificates|certifications|activities|achievements|awards|honou?rs|recognition)$/i;
const recognitionHeading = /^(?:activities|achievements|awards|honou?rs|recognition)$/i;
const summaryHeading = /^(?:(?:professional |career )?(?:summary|objective)|(?:professional )?profile)(?:\s*:\s*(.*))?$/i;
const projectsHeading = /^(?:(?:academic|personal|selected|technical|professional|relevant|key|university)\s+)?projects?$/i;
const workHeading = /^(?:(?:(?:professional|work|relevant|employment|career|additional) )?experience|(?:work|employment) history|employment)$/i;
const nextSection = /^(?:(?:spoken )?languages|language proficiency|volunteer(?:ing| experience)?|references|interests|publications|professional development|training|courses|contact(?: information)?|links)$/i;

export const resumeSkillExtractionInstructions = 'Copy individual skills explicitly listed in the resume’s skills section. Keep the original names and qualifiers, including basics, fundamentals and stated proficiency. Keep role and project technologies under their own entries. Omit headings, standalone proficiency labels, planned learning, and technologies the candidate says they have not used.';

export const resumeSectionInstructions = 'Transcribe responsibilities, bullets, and languages in their original order and wording. Copy the job title into title and the employer into company, even when they share a source line. Use only a short explicit role as headline. Put objectives in summary. Never copy a global skills list into projects. Include the result of each award in its description. Copy the full hyperlink destinations, including URLs appended to PDF lines by annotation extraction. Copy each named project with its documented functionality, implementation, tools and URL. Preserve every institution, including entries without a named degree. Keep institution, degree, field of study, location and dates separate. Put credentials in certifications and awards or recognition in awards. Keep job achievements under the role where they are documented. Copy entry names and any stated issuer and date.';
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
  const monthFirst = /^(0[1-9]|1[0-2])[/-](\d{4})$/.exec(date ?? '');
  if (monthFirst && source) return monthFirst[2] + '-' + monthFirst[1];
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
  if (labels.every(label => recognitionHeading.test(label)) && !/^activities$/i.test(heading)) return 'awards';
  if (labels.every(label => certificationHeading.test(label))) return 'certifications';
  const label = heading.split(':', 1)[0].trim();
  if (workHeading.test(label) || nextSection.test(label) || skillsHeading.test(label)) return 'other';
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
    else if (section && section !== 'other' && line.trim()) sections[section].push(line.trim());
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
    const [name, organization, year] = line.split(/\s*\|\s*/);
    if (name && organization && year && /\b(?:19|20)\d{2}\b/.test(year)) {
      const next = sections.awards[index + 1] ?? '';
      const description = !next.includes('|') && /[.!?]$/.test(next) ? next : undefined;
      const repeated = honors.filter(item => (!item.date || item.date.includes(year))
        && (appearsIn(name, item.name) || appearsIn(item.name, name) || (description && appearsIn(item.name, description))));
      for (const item of repeated) honors.splice(honors.indexOf(item), 1);
      honors.push({ ...repeated[0], name, issuer: organization, date: year, description: description || repeated[0]?.description });
      continue;
    }
    if (honors.some(item => item.description === line)) continue;
    if (!/\b(?:hackathon|award|winner|finalist|honou?rs|prize|dean)\b/i.test(name) ||
      honors.some(honor => appearsIn(honor.name, name) || appearsIn(name, honor.name))) continue;
    const [issuer, date] = (sections.awards[index + 1] ?? '').split(/\s+\/\s+/);
    honors.push({ name, issuer: date ? issuer.trim() : '', date: date?.trim() });
  }
  // DOCX table rows sometimes arrive joined immediately after the preceding date.
  const rows = sections.education.join('\n').split(/\n|(?<=\d{2}\/\d{4})(?=[A-Z])/);
  for (const row of rows) {
    const [credential, school, dates] = row.split(/\s*\|\s*/);
    const period = /^(\d{2}\/\d{4})\s+(?:to|[-–—])\s+(\d{2}\/\d{4}|present)$/i.exec(dates ?? '');
    if (!credential || !school || !period) continue;
    const [institution, ...location] = school.split(/,\s*/);
    const [degree, fieldOfStudy] = credential.split(/\s+in\s+|,\s+/i, 2);
    const matches = education.filter(item => (appearsIn(institution, item.institution) || appearsIn(credential, item.institution))
      && (!item.fieldOfStudy || appearsIn(item.fieldOfStudy, credential))
      && (!item.degree || appearsIn(degree, item.degree) || appearsIn(item.degree, credential)));
    const record = { institution, degree, fieldOfStudy, location: location.join(', '), startDate: period[1], endDate: period[2] };
    if (matches.length === 1) Object.assign(matches[0], record);
    else if (!matches.length) education.push({ ...record, highlights: [] });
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
    if (entry.institution.trim() && !appearsIn(entry.degree, entry.institution)) {
      const matchingNames = unique(institutions.filter(school => appearsIn(entry.institution, school.institution)).map(school => school.institution));
      if (matchingNames.length === 1) education[index] = { ...entry, institution: matchingNames[0] };
      continue;
    }
    if (!entry.degree.trim()) continue;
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
    if (index === -1) return { ...project, url };
    const nextProject = sections.projects.findIndex((line, lineIndex) => lineIndex > index &&
      projects.some(other => other !== project && sourcePhrasePattern(other.name).test(line)));
    const block = sections.projects.slice(index, nextProject === -1 ? undefined : nextProject).join('\n');
    const urls = block.match(/(?:https?:\/\/|\b(?:www\.)?github\.com\/)[^\s<>]+/gi) ?? [];
    const link = urls.length === 1 ? urls[0].replace(/^(?!https?:\/\/)/i, 'https://') : null;
    const technologies = project.technologies.filter(term => containsJobKeyword(block, term, true));
    return { ...project, technologies, url: url || link };
  });
  const contactLines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 12);
  const firstHeading = contactLines.findIndex(line => sectionOf(line));
  if (firstHeading >= 0) contactLines.splice(firstHeading);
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
      headline: resume.basics.headline && resume.basics.headline.length <= 80
        && !/[.!?]$|[\r\n@]/.test(resume.basics.headline) && resume.basics.headline !== resume.basics.summary
        && (!source || appearsIn(resume.basics.headline, contact)) ? resume.basics.headline : headline,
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

// A blocked rewrite should not turn a detailed summary into a list of tools.
// Keep complete source sentences in their original order, including the introduction.
export function selectSummarySentences(summary: string, jobTerms: string[], limit = 55): string | undefined {
  const sentences = Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(summary),
    item => item.segment.trim()).filter(Boolean);
  const candidates = sentences.map((text, index) => ({
    text, index, words: text.split(/\s+/).length,
    relevance: jobTerms.filter(term => containsJobKeyword(text, term, true)).length,
  }));
  const first = candidates.shift();
  if (!first || first.words > limit) return undefined;
  const selected = [first];
  let remaining = limit - first.words;
  for (const sentence of candidates.sort((a, b) => b.relevance - a.relevance)) {
    if (selected.length === 3) break;
    if (sentence.words > remaining || selected.some(s => s.text === sentence.text)) continue;
    selected.push(sentence);
    remaining -= sentence.words;
  }
  return selected.sort((a, b) => a.index - b.index).map(s => s.text).join(' ');
}

export function suggestSourceSummary(resume: { experience: { title: string }[]; skills: { name: string }[] }, originalText?: string) {
  const inSource = (wording: string) => !originalText || sourcePhrasePattern(wording).test(originalText);
  const title = resume.experience.map(role => role.title.trim()).find(name => name && inSource(name));
  const skills = unique(resume.skills.map(skill => skill.name.trim()).filter(name => name && inSource(name))).slice(0, 3);
  if (title && skills.length) {
    const tools = new Intl.ListFormat('en', { type: 'conjunction' }).format(skills);
    return `${title.replace(/\.$/, '')} with experience in ${tools}.`;
  }
  return skills.length ? `Skills include ${skills.join(', ')}.` : undefined;
}

export const excludedSkillClaim = /\b(?:no (?:prior )?(?:experience|knowledge|familiarity)|never (?:used|worked with)|unfamiliar|not (?:used|familiar)|planned learning|to learn|interested in learning)\b/i;
const skillProficiency = /^(?:beginner|intermediate|advanced|expert|basic|proficient|familiar)$/i;
const skillName = (name: string) => name.length > 0 && name.length <= 160
  && !skillsHeading.test(name) && !groupLabel.test(name)
  && !skillProficiency.test(name) && !/^page \d+(?: of \d+)?$/i.test(name)
  && !excludedSkillClaim.test(name) && !/https?:\/\/|\S+@\S+/i.test(name);

function listedSkills(source: string): CanonicalResume['skills'] {
  let inSkills = false;
  let category: string | undefined;
  let proficiency: string | undefined;
  const categories = new Set<string>();
  const skills: CanonicalResume['skills'] = [];
  for (const line of source.split(/\r?\n/)) {
    let content = line.trim().replace(/^(?:[-*]\s+|[•▪‣]\s*)/, '');
    const [heading, inline] = content.split(/(?:\s+[—–-]\s+|:)(.*)/s);
    if (skillsHeading.test(heading.trim())) {
      inSkills = true;
      category = undefined;
      proficiency = undefined;
      content = inline?.trim() ?? '';
    } else if (sectionOf(content)) {
      inSkills = false;
    }
    if (!inSkills || !content) continue;

    for (const row of content.split(/[;|](?![^()]*\))/)) {
      const [prefix, value] = row.trim().split(/:(.*)/s);
      const label = prefix.trim();
      if (value !== undefined && skillProficiency.test(value.trim())) {
        if (skillName(label)) skills.push({ name: `${label} (${value.trim()})`, category });
        continue;
      }
      if (value !== undefined || groupLabel.test(label)) {
        proficiency = skillProficiency.test(label) ? label : undefined;
        category = proficiency ? undefined : label;
        categories.add(label.toLowerCase());
      }
      if (category && excludedSkillClaim.test(category)) continue;
      const listing = value ?? (groupLabel.test(label) ? '' : label);
      for (const part of listing.split(/[,•·▪‣](?![^()]*\))/)) {
        const name = part.trim();
        if (excludedSkillClaim.test(name)) break;
        if (skillName(name)) skills.push({ name: proficiency ? `${name} (${proficiency})` : name, category });
      }
    }
  }
  return skills.filter(skill => !categories.has(skill.name.toLowerCase()));
}

function recoverEmployer(role: CanonicalResume['experience'][number], lines: string[], allowComma: boolean) {
  const title = resumeText(role.title);
  const company = resumeText(role.company);
  if (!title || (company && company.toLowerCase() !== title.toLowerCase())) return role;

  const employerAfterTitle = new RegExp(`^${escapeRegExp(title)}(?:\\s+at\\s+${allowComma ? '|\\s*,\\s*' : ''})(.+)$`, 'i');
  const employers = new Map<string, string>();
  for (const [lineIndex, line] of lines.entries()) {
    if (sectionOf(line) || /^[-*•▪‣]\s/.test(line)) continue;
    const fields = resumeText(line).split(/\s*[|·]\s*|\s+[-–—]\s+/);
    const index = fields.findIndex(field => field.toLowerCase() === title.toLowerCase());
    const labelledEmployer = fields.length === 1 && index === 0
      ? /^(?:employer|company)\s*:\s*(.+)$/i.exec(lines[lineIndex + 1] ?? '')?.[1]
      : undefined;
    const candidate = (labelledEmployer ?? (index === -1 ? employerAfterTitle.exec(fields[0])?.[1] : fields[index === 0 ? 1 : 0]))
      ?.replace(/^(?:employer|company)\s*:\s*/i, '').trim();
    if (!candidate || !/\p{L}/u.test(candidate) || candidate.toLowerCase() === title.toLowerCase() || /\b(?:19|20)\d{2}\b|@|[:;!?]/i.test(candidate)) continue;
    if (candidate.toLowerCase() === role.location?.trim().toLowerCase() || /^(?:remote|hybrid|on[ -]?site|present|current)$/i.test(candidate)) continue;
    employers.set(candidate.toLowerCase(), candidate);
  }
  return employers.size === 1 ? { ...role, company: [...employers.values()][0] } : role;
}

/** Recover documented experience, education and skills from the source. */
export function sourceResumeFacts(resume: CanonicalResume, source?: string): CanonicalResume {
  const sourceText = source?.normalize('NFKC');
  const sourceLines = (sourceText ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const start = sourceLines.findIndex(line => workHeading.test(line.replace(/:\s*$/, '')));
  const end = start === -1 ? -1 : sourceLines.findIndex((line, index) => index > start && Boolean(sectionOf(line)));
  const experienceLines = sourceLines.slice(start + 1);
  const experienceText = experienceLines.join('\n');
  const employerLines = end === -1 ? experienceLines : sourceLines.slice(start + 1, end);
  const roles = resume.experience.map(role => recoverEmployer(role, employerLines, start !== -1));
  const companyMatches = roles.map(role => experienceText && role.company.trim()
    ? sourcePhrasePattern(role.company.normalize('NFKC')).exec(experienceText)
    : null);
  const roleCount = new Map<string, number>();
  for (const role of roles) {
    const key = role.company.toLowerCase();
    roleCount.set(key, (roleCount.get(key) ?? 0) + 1);
  }
  const normalizeNames = (names: string[]) => unique(names.flatMap(parts)
    .map(name => name.replace(/\s*\((?:beginner|intermediate|advanced|expert)\)$/i, ''))
    .filter(skillName));
  const inSource = (name: string) => !sourceText || containsJobKeyword(sourceText, name, true);

  const experience = roles.map((role, index) => {
    const companyMatch = companyMatches[index];
    // A labelled role followed by a continuous bullet list has an unambiguous source order.
    const headings = experienceLines.flatMap((line, lineIndex) => {
      const fields = line.toLowerCase().split(/\s+\|\s+/);
      return fields.includes(role.company.toLowerCase()) && fields.includes(role.title.toLowerCase()) ? [lineIndex] : [];
    });
    const bullets: string[] = [];
    let documentedPeriod: { location: string; startDate: string; endDate: string; current: boolean } | undefined;
    if (headings.length === 1) {
      let at = headings[0] + 1;
      if (experienceLines[at]?.includes('|') && /\b(?:19|20)\d{2}\b/.test(experienceLines[at])) {
        const period = /^([^|]+)\s*\|\s*([A-Za-z]+ \d{4}|\d{4})\s+[-–—]\s+([A-Za-z]+ \d{4}|\d{4}|present|current)$/i.exec(experienceLines[at]);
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
      while (/^[-•▪‣]\s+/.test(experienceLines[at] ?? '')) {
        bullets.push(experienceLines[at++].replace(/^[-•▪‣]\s+/, ''));
      }
      // Mixed layouts and wrapped PDF lines still need the parser's complete entry.
      const next = experienceLines[at];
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
  const skills = sourceText ? listedSkills(sourceText) : resume.skills.filter(skill => skillName(skill.name.trim())
    && skill.name.trim().toLowerCase() !== skill.category?.trim().toLowerCase());
  return {
    ...resume, ...sections, experience,
    education: normalizeResumeEducation(sections.education.map(entry => ({
      ...entry, startDate: retainDatePrecision(entry.startDate, sourceText), endDate: retainDatePrecision(entry.endDate, sourceText),
    }))),
    awards: sections.awards.map(entry => ({ ...entry, date: retainDatePrecision(entry.date, sourceText) })),
    skills: uniqueResumeSkills(skills),
  };
}
