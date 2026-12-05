const contactFields = ['name', 'headline', 'email', 'phone', 'location', 'linkedin', 'github', 'website'] as const;
const roleFields = ['company', 'title', 'location', 'startDate', 'endDate'] as const;
const schoolFields = ['institution', 'degree', 'fieldOfStudy', 'location', 'startDate', 'endDate'] as const;
const projectFields = ['name', 'url'] as const;
type Facts<K extends string> = Partial<Record<K, string | null>>;
type ResumeFacts = {
  basics: Facts<typeof contactFields[number]>;
  experience: Facts<typeof roleFields[number]>[];
  education: Facts<typeof schoolFields[number]>[];
  projects: Facts<typeof projectFields[number]>[];
};

export interface ResumeFactCorrection { field: string; before: string; after: string }

/** Only factual fields exposed in the manual editor can be explicitly corrected at approval. */
export function reviewResumeFacts<T extends ResumeFacts>(source: T, draft: ResumeFacts, confirmed: ResumeFactCorrection[] = []) {
  const corrections: ResumeFactCorrection[] = [];
  const baseline = structuredClone(source);
  function compare<K extends string>(original: Facts<K>, edited: Facts<K> | undefined, keys: readonly K[], prefix: string) {
    if (!edited) return;
    for (const key of keys) {
      const before = original[key]?.trim();
      const after = edited[key]?.trim();
      if (!before || !after || before === after) continue;
      const field = prefix + '.' + key;
      corrections.push({ field, before, after });
      if (confirmed.some(change => change.field === field && change.before === before && change.after === after)) original[key] = after;
    }
  }
  compare(baseline.basics, draft.basics, contactFields, 'basics');
  baseline.experience.forEach((role, i) => compare(role, draft.experience[i], roleFields, `experience[${i}]`));
  baseline.education.forEach((school, i) => compare(school, draft.education[i], schoolFields, `education[${i}]`));
  baseline.projects.forEach((project, i) => compare(project, draft.projects[i], projectFields, `projects[${i}]`));
  return { baseline, corrections };
}
