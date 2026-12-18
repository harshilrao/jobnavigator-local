import { summaryWarnings, containsJobKeyword, resumeText } from '@jobnavigator/shared';
import { selectSummarySentences } from './sourceResumeFacts';

interface SummaryRequest {
  terms: string[];
  focus: string[];
  targetTitle?: string;
  duration?: string;
  evidence: string;
  facts: string;
  experienceMonths?: number;
  keyword?: string;
  selectedKeywords?: string[];
  automatic?: boolean;
  watchSummary?: boolean;
  original: string;
  previousSuggestions?: string[];
}

const objective = /\b(?:interested in|interests? in|seeking|looking for (?:a|an)|i (?:aim|want|hope) to|eager to learn|explor(?:e|ing) .{0,30}opportunities|passionate about|dynamic professional|strong team player|passion for|committed to leveraging|focused on [^.!?]{1,35}, [^.!?]{1,35},? and [^.!?]{1,25}(?=[.!?]|$)|results[- ]driven|proven track record|highly motivated)\b/i;
const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[.!?,;:\s]+/g, ' ').trim();

// When the model ignores the posting, reuse complete, relevant lines from the
// current draft. A focus term is never converted into a fabricated past achievement.
function recoverSummary(input: SummaryRequest, missed: string) {
  const { focus, keyword, targetTitle, duration } = input;
  const context = [input.facts, input.evidence, input.original].join('\n');
  const count = (line: string) => focus.filter(term => containsJobKeyword(line, term)).length;
  const lines = [...new Set(context.split(/\n|(?<=[.!?])\s+/).map(line => line.trim().replace(/^[-•]\s*/, '')))]
    .filter(line => !/^Current (?:professional headline|location):/i.test(line)
      && line.split(/\s+/).length >= 5 && count(line) && !objective.test(line))
    .sort((a, b) => count(b) - count(a)).slice(0, 2)
    .map(line => /[.!?]$/.test(line) ? line : line + '.');
  if (input.automatic && input.facts.trim()) {
    const intro = targetTitle && duration ? targetTitle + ' with ' + duration + ' of overall professional experience.' : '';
    const work = [...new Set(input.facts.split(/\n|(?<=[.!?])\s+/).map(line => line.trim().replace(/^[-•]\s*/, '')))]
      .filter(line => line.split(/\s+/).length >= 5 && !objective.test(line) && !/\b(?:i|my|me|myself)\b/i.test(line))
      .sort((a, b) => count(b) - count(a)).map(line => /[.!?]$/.test(line) ? line : line + '.');
    if (work.length) return selectSummarySentences([intro, ...work].filter(Boolean).join(' '), focus, 65) ?? '';
  }
  const used = lines.join(' ');
  const extra = focus.filter(term => !containsJobKeyword(used, term)
    && (term === keyword || containsJobKeyword(context, term))).slice(0, 3);
  if (!lines.length && !extra.length) extra.push(...focus.slice(0, 2));
  const list = new Intl.ListFormat('en', { type: 'conjunction' }).format(extra);
  const role = targetTitle?.trim() || 'Professional';
  const lead = role + (duration ? ' with ' + duration + ' of overall experience' : '')
    + (list ? ' focused on ' + list : '') + '.';
  const combined = [targetTitle || list ? lead : '', ...lines].filter(Boolean).join(' ');
  return selectSummarySentences(combined, focus, 65) || used || missed;
}

/** Prefer concise wording. A useful suggestion stays editable if the retry is worse. */
export async function suggestJobSummary(
  input: SummaryRequest,
  draft: (instruction?: string, previousAttempt?: string) => Promise<{ text: string | null }>,
) {
  const { terms, focus, targetTitle, experienceMonths, keyword, original, previousSuggestions = [] } = input;
  let missed = '';
  const seen = new Set([original, ...previousSuggestions].map(key));
  const relevant = (value: string) => !terms.length || terms.some(term => containsJobKeyword(value, term))
    || Boolean(keyword && containsJobKeyword(value, keyword));
  const selections = input.selectedKeywords?.length ? input.selectedKeywords : keyword ? [keyword] : [];
  const matchesSelection = (value: string) => selections.every(term => containsJobKeyword(value, term));
  const minimum = Math.min(5, focus.length);
  let best: { text: string; notice: string; rank: number } | undefined;
  let retry = '';
  let previousAttempt = '';
  let error = 'The model returned an empty summary. Try generating again.';

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await draft(retry, previousAttempt).catch(error => {
      if (best || missed) return { text: null };
      throw error;
    });
    const full = resumeText(result.text).replace(/^[-*•]\s+/, '').replace(/\s+/g, ' ');
    previousAttempt = full;
    if (!full) {
      retry = 'Return a nonempty summary in the JSON text field.';
      continue;
    }
    if (seen.has(key(full))) {
      retry = 'The wording was repeated. Change the opening and sentence structure.';
      error = 'The model repeated an existing summary. Try a different opening or choose a job keyword.';
      continue;
    }
    if (input.automatic && (/\b(?:i|my|me|myself)\b/i.test(full) || objective.test(full))) {
      missed = full;
      retry = 'Remove first person and generic self-praise. Connect relevant work to ' + focus.slice(0, 5).join(', ');
      continue;
    }
    if (!relevant(full)) {
      missed = full;
      retry = 'Rewrite for the posted role. Use these exact priority terms naturally: ' + focus.slice(0, 5).join(', ')
        + '. Describe concrete work. Remove unrelated roles and career goals.';
      continue;
    }

    // Never truncate mid-sentence or lose the only term tying the draft to this job.
    const short = selectSummarySentences(full, selections.length ? selections : terms, 65);
    const concise = short && !seen.has(key(short)) && relevant(short)
      && (!matchesSelection(full) || matchesSelection(short));
    const text = concise ? short : full;
    const selected = matchesSelection(text);
    const sentences = Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text));
    const opening = sentences[0]?.segment ?? '';
    const count = text.split(/\s+/).length;
    const covered = focus.filter(term => containsJobKeyword(text, term)).length;
    const notes: string[] = [];
    const watching = input.automatic || input.watchSummary;
    if (watching) notes.push(...summaryWarnings(text, terms, { original, selected: selections }));
    if (!watching && !selected) notes.push('Include the selected keywords ' + selections.filter(term => !containsJobKeyword(text, term)).join(', ') + '.');
    if (objective.test(text)) notes.push('Replace career goals and clichés with specific contributions.');
    if (!concise || count > 65) notes.push('Please shorten the summary to 65 words or fewer.');
    if (input.automatic && !targetTitle && covered < Math.min(3, minimum)) {
      notes.push('Connect the work to more relevant posting terms where appropriate.');
    }
    if (targetTitle) {
      if (!containsJobKeyword(opening, targetTitle)) notes.push('Lead with the target role: ' + targetTitle + '.');
      if ((!watching && sentences.length !== 3) || count < 45) notes.push('Aim for three sentences and 45–65 words.');
      if (experienceMonths && !/\b(?:years?|months?)\b/i.test(opening)) notes.push('Mention overall experience in the opening sentence.');
      if (covered < minimum) notes.push('Use ' + minimum + ' relevant focus terms naturally.');
    }
    if (!notes.length) return { text };
    const rank = Number(selected) * 30 - Number(objective.test(text)) * 12 - notes.length * 2 + Math.min(covered, 8);
    if (!best || rank > best.rank) best = { text, notice: notes.join(' '), rank };
    retry = 'Revise previousAttempt. ' + notes.join(' ');
  }
  if (best) return { text: best.text, notice: best.notice };
  if (input.automatic) {
    const text = recoverSummary({ ...input, original: '' }, '');
    if (!text || text.split(/\s+/).length < 8) return { error: 'Review the summary for this job.' };
    return { text, notice: 'The AI missed relevant work. This version uses lines from your resume. Review it before approval.' };
  }
  if (missed) {
    const text = recoverSummary(input, missed);
    return {
      text: seen.has(key(text)) ? missed : text,
      notice: 'The model missed the posting’s focus. Review this draft before applying it.',
    };
  }
  return { error };
}
