import { resumeEntry, resumeText } from './resumePresentation';

type Education = {
  institution?: string | null;
  degree?: string | null;
  fieldOfStudy?: string | null;
  location?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  gpa?: string | null;
  highlights?: string[];
};

const key = (value?: string | null) => resumeText(value).normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const qualification = (entry: Education) => key([entry.degree, entry.fieldOfStudy].filter(Boolean).join(' '))
  .replace(/\bin\b/g, ' ').replace(/\s+/g, ' ').trim();
const metadata = ['location', 'startDate', 'endDate', 'gpa'] as const;

/** Collapse repeated records while preserving distinct credentials, dates and source details. */
export function normalizeResumeEducation<T extends Education>(entries: T[]): T[] {
  const normalized: T[] = [];
  for (const entry of entries) {
    const institution = resumeText(entry.institution);
    const school = key(institution);
    const escapedSchool = institution.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rawDegree = resumeText(entry.degree);
    const degree = school && key(rawDegree) === school ? '' : school
      ? rawDegree.replace(new RegExp(`(?:\\s*[,|]\\s*|\\s+(?:at|from|[–—-])\\s+)${escapedSchool}$`, 'iu'), '').trim()
      : rawDegree;
    const rawField = resumeText(entry.fieldOfStudy);
    const field = key(rawField);
    const fieldOfStudy = field && field !== school && !` ${key(degree)} `.includes(` ${field} `) ? rawField : undefined;
    if (!institution && !degree && !fieldOfStudy) continue;
    const cleaned = { ...entry, institution, degree, fieldOfStudy };
    const credential = qualification(cleaned);
    if (entry.highlights) {
      const repeated = new Set([school, key(degree), key(fieldOfStudy), credential]);
      cleaned.highlights = resumeEntry({ highlights: entry.highlights }).highlights
        .filter(line => !repeated.has(key(line)) && !repeated.has(qualification({ degree: line })));
    }

    const match = normalized.find(previous => key(previous.institution) === school && qualification(previous) === credential
      && metadata.every(field => !key(previous[field]) || !key(cleaned[field]) || key(previous[field]) === key(cleaned[field])));
    if (!match) {
      normalized.push(cleaned);
      continue;
    }
    for (const field of metadata) if (!key(match[field]) && key(cleaned[field])) match[field] = cleaned[field];
    if (match.highlights || cleaned.highlights) {
      match.highlights = resumeEntry({ highlights: [...(match.highlights ?? []), ...(cleaned.highlights ?? [])] }).highlights;
    }
  }

  return normalized.filter(entry => qualification(entry) || !normalized.some(previous => previous !== entry
    && qualification(previous) && key(previous.institution) === key(entry.institution)
    && metadata.every(field => !key(entry[field]) || key(previous[field]) === key(entry[field]))
    && (entry.highlights ?? []).every(line => previous.highlights?.some(other => key(line) === key(other)))));
}
