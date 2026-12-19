import { containsJobKeyword, findJobKeywords, keywordEvidenceIn, postingSections } from '@jobnavigator/shared';
import type { JobDoc } from './job.model';

export const keywordExtractionVersion = 1;

type Arrangement = JobDoc['workArrangement'];

function arrangementLabel(value: string): Arrangement {
  if (/^(?:hybrid|(?:remote|on[- ]?site)\s*(?:\/|or)\s*hybrid)\b/i.test(value)) return 'hybrid';
  if (/^(?:(?:fully|100%)\s+)?(?:remote|work from home)\b/i.test(value)) return 'remote';
  if (/^(?:on[- ]?site|in[- ]?person|in[- ]?office)\b/i.test(value)) return 'onsite';
}

/** Prefer the posting's explicit work location to general mentions of flexible work. */
export function workArrangementFor(job: {
  description?: string;
  location?: string;
  title?: string;
  workArrangement?: Arrangement;
  isRemote?: boolean;
}): Arrangement {
  const description = job.description ?? '';
  const labelled = description.match(/\bwork (?:location|arrangement|model|mode|setting)\s*:\s*([^\n]+)/i);
  const explicit = labelled && arrangementLabel(labelled[1]);
  if (explicit) return explicit;
  if (job.workArrangement) return job.workArrangement;
  if (job.isRemote) return 'remote';
  const location = description.match(/(?:^|\n)\s*location\s*:\s*([^\n]+)/i)?.[1];
  for (const field of [job.location, location]) {
    if (!field) continue;
    const suffix = field.match(/(?:\(|\s[-–|]\s)([^()]+)\)?\s*$/)?.[1];
    const arrangement = arrangementLabel(suffix ?? field);
    if (arrangement) return arrangement;
  }
  const titleTag = job.title?.match(/(?:\(|\s[-–|]\s)((?:fully )?remote|hybrid|on[- ]?site|in[- ]?person)\)?\s*$/i);
  return titleTag ? arrangementLabel(titleTag[1]) : undefined;
}

function requirements(description: string): string[] {
  const items: string[] = [];
  let inSection = false;
  for (const line of postingSections(description).split(/\r?\n/)) {
    const value = line.trim().replace(/^[-•*]\s*/, '');
    const heading = /^(?:(?:minimum|required|job|key) )?(?:requirements?|qualifications?|what you bring|must have|what we need|we need|should have)(?:\s*:\s*(.*))?$/i.exec(value);
    if (heading) inSection = true;
    if (!inSection) continue;
    if (/^(?:nice to have|preferred|benefits|what we offer|what you'll do|responsibilities|about (?:us|the role)|compensation|pay|work location|job type)\b/i.test(value)) break;
    for (const entry of (heading ? heading[1] ?? '' : value).split(/[•*;]/)) {
      const item = entry.trim();
      if (item.length > 1 && item.length < 200) items.push(item);
      if (items.length === 10) return items;
    }
  }
  return items;
}

/**
 * Extract derived fields from job description text.
 * These are clearly labelled as DERIVED and not employer-verified.
 */
export function extractDerivedFields(description?: string): {
  keywordExtractionVersion: number;
  derivedSkills: string[];
  derivedExperienceYears?: string;
  derivedEducation?: string;
  derivedBenefits: string[];
  derivedRequirements: string[];
} {
  const result = {
    keywordExtractionVersion,
    derivedSkills: [] as string[],
    derivedExperienceYears: undefined as string | undefined,
    derivedEducation: undefined as string | undefined,
    derivedBenefits: [] as string[],
    derivedRequirements: [] as string[],
  };

  if (!description) return result;

  const text = description.toLowerCase();

  // Use the same aliases and labelled skill lists as resume matching.
  result.derivedSkills = findJobKeywords(description)
    .filter(keywordEvidenceIn(description))
    .map(skill => skill.toLowerCase());

  // Extract experience years (e.g., "5 years", "3+ years", "2-5 years")
  const experienceMatch = text.match(/(\d+\+?\s*(?:-|to)\s*\d+\s*years?|\d+\+?\s*years?)/i);
  if (experienceMatch) {
    result.derivedExperienceYears = experienceMatch[1].trim();
  }

  // Extract education requirements
  const educationKeywords = [
    'bachelor', 'master', 'phd', 'doctorate', 'degree', 'diploma', 'certification',
    'associate', 'bs', 'ms', 'ba', 'ma',
  ];
  for (const edu of educationKeywords) {
    if (containsJobKeyword(text, edu)) {
      result.derivedEducation = edu;
      break;
    }
  }

  // Extract benefits
  const benefitKeywords = [
    'health insurance', 'dental', 'vision', '401k', '401(k)', 'pension', 'rrsp',
    'paid time off', 'pto', 'vacation', 'sick leave', 'parental leave',
    'remote work', 'flexible hours', 'work from home', 'wfh', 'hybrid',
    'learning budget', 'education stipend', 'conference', 'training',
    'stock options', 'equity', 'bonus', 'profit sharing',
    'gym', 'wellness', 'mental health', 'therapy',
  ];
  for (const benefit of benefitKeywords) {
    if (text.includes(benefit)) {
      result.derivedBenefits.push(benefit);
    }
  }

  result.derivedRequirements = requirements(description);

  return result;
}

/** Older listings use the same extraction as a refreshed listing, without a write on read. */
export function currentDerivedFields(job: Pick<JobDoc, 'description' | 'keywordExtractionVersion' | 'derivedSkills'
  | 'derivedBenefits' | 'derivedExperienceYears' | 'derivedEducation' | 'derivedRequirements'>) {
  if (job.keywordExtractionVersion !== keywordExtractionVersion) return extractDerivedFields(job.description);
  return {
    keywordExtractionVersion,
    derivedSkills: job.derivedSkills ?? [],
    derivedExperienceYears: job.derivedExperienceYears,
    derivedEducation: job.derivedEducation,
    derivedBenefits: job.derivedBenefits ?? [],
    derivedRequirements: job.derivedRequirements ?? [],
  };
}

/** Explicitly clear optional fields when the revised text no longer mentions them. */
export function derivedFieldUpdate(description: string) {
  const fields = extractDerivedFields(description);
  const set: Record<string, string | string[] | number> = {};
  const unset: Record<string, ''> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) unset[key] = '';
    else set[key] = value;
  }
  return { set, unset };
}
