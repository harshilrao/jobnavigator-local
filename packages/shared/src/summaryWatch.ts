import { containsJobKeyword, jobKeywordSpellings } from './resumeKeywords';

export type SummaryContext = { original?: string | null; selected?: string[] };

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const id = (term: string) => jobKeywordSpellings(term)[0].toLowerCase();
const pronouns = /\b(?:I|[Mm]y|[Mm]yself|[Mm]e|[Ww]e|[Oo]ur|[Oo]urs|us)\b/;
export const hasSummaryPronouns = (text: string) => pronouns.test(text);
const duration = /\b(?:\d+(?:\.\d+)?\+?|one|two|three|four|five|six|seven|eight|nine|ten|several)\s+(?:years?|months?)['’]?\s+(?:of\s+)?(?:professional\s+)?(?:experience\s+)?(?:in|with|using|working with|focused on|specializing in)\s+([^.;]+)/i;

// These are editing prompts, never proof that a candidate lacks a skill.
export function summaryWarnings(text: string, terms: string[], context: SummaryContext = {}) {
  const messages: string[] = [];
  const selected = context.selected ?? [];
  const requested = new Set(selected.map(id));
  const missing = selected.filter(term => !containsJobKeyword(text, term));
  if (missing.length) messages.push('Missing selected terms — ' + missing.join(', ') + '. Include them where they fit the work.');
  const dropped = terms.filter(term => !requested.has(id(term)) && context.original
    && containsJobKeyword(context.original, term) && !containsJobKeyword(text, term));
  if (dropped.length) messages.push('Removed from the previous summary — ' + dropped.join(', ') + '. Restore any that still describe relevant work.');
  if (!text.trim()) return messages;

  const lines = Array.from(sentences.segment(text), part => part.segment.trim());
  if (lines.length !== 3) messages.push('Aim for three sentences covering the role, a contribution and its effect.');
  if (hasSummaryPronouns(text)) messages.push('Remove personal pronouns. Lead with the role or action.');
  if (/\b(?:(?:strong|solid|extensive) (?:background|track record)|proven track record|highly (?:motivated|skilled)|results[- ]driven|dynamic professional|strong team player|passion for|committed to leveraging)\b/i.test(text))
    messages.push('Replace generic praise with a specific action and its result.');
  const all = [...new Set([...selected, ...terms])];
  for (const line of lines) {
    const scope = duration.exec(line)?.[1];
    if (!scope) continue;
    const skills = all.filter(term => containsJobKeyword(scope, term));
    if (skills.length) {
      messages.push('The duration may imply time spent specifically on ' + skills.join(', ') + '. Separate overall experience from individual skills.');
      break;
    }
  }
  const repeated = lines.flatMap(line => {
    const seen = new Set<string>();
    return (line.toLowerCase().match(/[\p{L}\p{N}]{6,}/gu) ?? []).filter(word => {
      if (seen.has(word)) return true;
      seen.add(word);
      return false;
    });
  });
  if (repeated.length) messages.push('Repeated wording in one sentence — ' + [...new Set(repeated)].join(', ') + '. Rephrase or combine the ideas.');
  const list = lines.find(line => {
    const matches = new Set(all.filter(term => containsJobKeyword(line, term)).map(id));
    return matches.size >= 3 && /[,|;]/.test(line) &&
      (/\b(?:skills include|expertise in|proficient in|focused on|strong background in|knowledge of)\b/i.test(line)
       || line.split(/\s+/).length <= matches.size * 2 + 1);
  });
  if (list) messages.push('A sentence reads like a keyword list. Show how the tools contributed to a task or outcome.');
  return messages;
}
