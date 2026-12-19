import { z } from 'zod';
import {
  containsJobKeyword, matchTarget, resumeMatch, scanAutoResume, unfinishedWording, resumeContributionKey,
} from '@jobnavigator/shared';
import type { CanonicalResume } from '../resume.model';
import { preservesResumeClaims } from './resumeRewritePolicy';

export const matchEdits = z.object({
  edits: z.array(z.object({ id: z.string(), text: z.string().trim().min(1).max(1600) })).max(6),
});
type Edits = z.infer<typeof matchEdits>;
type Request = {
  attempt: number;
  priorities: string[];
  missing: string[];
  summaryTerms: string[];
  fields: { id: string; text: string; context: string }[];
};

export function editable(draft: CanonicalResume) {
  const fields = new Map<string, { text: string; context: string; set: (text: string) => void }>();
  fields.set('summary', { text: draft.basics.summary ?? '', context: draft.basics.headline ?? '',
    set: text => { draft.basics.summary = text; } });
  for (const section of ['experience', 'projects'] as const) {
    draft[section].forEach((entry, i) => {
      const context = ['title' in entry ? entry.title : entry.name, ...entry.technologies].join(' · ');
      if (entry.description?.trim()) fields.set(section + i, { text: entry.description, context,
        set: text => { entry.description = text; } });
      entry.highlights.forEach((text, j) => {
        if (text.trim()) fields.set(section + i + '.' + j, { text, context, set: value => { entry.highlights[j] = value; } });
      });
    });
  }
  return fields;
}

export async function improveMatch(draft: CanonicalResume, description: string, terms: string[],
  generate: (request: Request, score: number) => Promise<Edits>) {
  let best = draft;
  let match = resumeMatch(best, description, terms);
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (match.score === null || match.score >= matchTarget) break;
    const candidate = structuredClone(best);
    const fields = editable(candidate);
    if (!match.summaryTerms.length && (!match.missing.length || fields.size === 1)) break;
    const { edits } = await generate({
      attempt,
      priorities: match.parts.filter(part => part.fraction < 1 && ['Core skills and duties', 'Experience and projects', 'Summary relevance'].includes(part.label))
        .sort((a, b) => b.weight * (1 - b.fraction) - a.weight * (1 - a.fraction)).map(part => part.label),
      missing: match.missing.slice(0, 12), summaryTerms: match.summaryTerms.slice(0, 5),
      fields: [...fields].slice(0, 32).map(([id, field]) => ({ id, text: field.text.slice(0, 800), context: field.context.slice(0, 250) })),
    }, match.score).catch(() => ({ edits: [] }));
    if (!edits.length) break;
    const seen = new Set([...fields.values()].map(field => resumeContributionKey(field.text)));
    const changed = new Set<string>();
    for (const { id, text } of edits) {
      const field = fields.get(id);
      if (!field || changed.has(id) || seen.has(resumeContributionKey(text)) || unfinishedWording.test(text)
        || /[\r\n<>]/.test(text) || (id === 'summary' && text.split(/\s+/).length > 65)
        || !preservesResumeClaims(field.text, '', text)
        || terms.some(term => containsJobKeyword(field.text, term) && !containsJobKeyword(text, term))) continue;
      // A weak suggestion must not cost the other entries their improvements.
      const before = scanAutoResume(candidate, terms);
      field.set(text);
      const after = scanAutoResume(candidate, terms);
      if (after.length > before.length || after.filter(item => item.level === 'error').length > before.filter(item => item.level === 'error').length) {
        field.set(field.text);
        continue;
      }
      seen.add(resumeContributionKey(text));
      changed.add(id);
    }
    const next = resumeMatch(candidate, description, terms);
    if (next.score !== null && next.score > match.score) {
      best = candidate;
      match = next;
    }
  }
  return best;
}
