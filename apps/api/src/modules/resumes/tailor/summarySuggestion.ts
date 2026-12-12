import { containsJobKeyword, resumeText } from '@jobnavigator/shared';
import { selectSummarySentences } from './sourceResumeFacts';

interface SummaryRequest {
  terms: string[];
  keyword?: string;
  original: string;
  previousSuggestions?: string[];
}

const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[.!?,;:\s]+/g, ' ').trim();

/** Prefer concise wording. A useful suggestion stays editable if the retry is worse. */
export async function suggestJobSummary(
  { terms, keyword, original, previousSuggestions = [] }: SummaryRequest,
  draft: (instruction?: string, previousAttempt?: string) => Promise<{ text: string | null }>,
) {
  const seen = new Set([original, ...previousSuggestions].map(key));
  const relevant = (value: string) => !terms.length || terms.some(term => containsJobKeyword(value, term))
    || Boolean(keyword && containsJobKeyword(value, keyword));
  const matchesSelection = (value: string) => !keyword || containsJobKeyword(value, keyword);
  let best: { text: string; notice: string; rank: number } | undefined;
  let retry = '';
  let previousAttempt = '';
  let error = 'The model returned an empty summary. Try generating again.';

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await draft(retry, previousAttempt);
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
    if (!relevant(full)) {
      retry = 'The previous attempt missed the job terms. Include the selected keyword or one of the focus terms verbatim.';
      error = 'The model missed the job keywords. Try selecting a specific term such as ' + (keyword || terms[0]) + '.';
      continue;
    }

    // Never truncate mid-sentence or lose the only term tying the draft to this job.
    const short = selectSummarySentences(full, keyword ? [keyword] : terms);
    const concise = short && !seen.has(key(short)) && relevant(short)
      && (!matchesSelection(full) || matchesSelection(short));
    const text = concise ? short : full;
    const selected = matchesSelection(text);
    if (concise && selected) return { text };

    const notes = [];
    if (!selected) notes.push('The draft omits “' + keyword + '”. Review the wording before applying it.');
    if (!concise) notes.push('Consider shortening this draft to 55 words and three sentences.');
    const rank = Number(selected) * 2 + Number(Boolean(concise));
    if (!best || rank > best.rank) best = { text, notice: notes.join(' '), rank };
    retry = [
      'Revise previousAttempt.',
      selected ? '' : 'Include the selected keyword exactly as written.',
      concise ? '' : 'Please shorten it to two complete sentences under 55 words.',
    ].join(' ');
  }
  return best ? { text: best.text, notice: best.notice } : { error };
}
