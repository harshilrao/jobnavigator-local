import { classifyJobKeywords, containsJobKeyword, findJobKeywords } from './resumeKeywords';

// Rank the posting independently of the applicant's existing skill list.
export function summaryFocus(description: string, hints: string[] = [], keyword?: string) {
  const terms = findJobKeywords(description, hints);
  const priority = classifyJobKeywords(description, terms);
  const weights = { Critical: 4, High: 3, Medium: 2, Low: 1 };
  const ranked = [...terms].sort((a, b) => weights[priority.get(b)!] - weights[priority.get(a)!]);
  const focus = keyword
    ? [keyword, ...ranked.filter(term => term.toLowerCase() !== keyword.toLowerCase())]
    : ranked;
  return { terms, focus: focus.slice(0, 12) };
}

/** Resume lines provide optional writing context, never a filter on posting terms. */
export function summaryContext(description: string, evidence: string[], hints: string[] = [], keyword?: string) {
  const { terms, focus } = summaryFocus(description, hints, keyword);
  const score = (line: string) => focus.filter(term => containsJobKeyword(line, term, true)).length;
  const ranked = [...new Set(evidence)].map(line => ({ line, score: score(line) }))
    .sort((a, b) => b.score - a.score);
  const lines: string[] = [];
  let remaining = 4000;
  for (const { line } of ranked) {
    if (line.length > remaining) continue;
    lines.push(line);
    remaining -= line.length + 1;
  }
  // Keep the role, relevant terms and closing requirements even for very long postings.
  const excerpt = focus.join(', ').slice(0, 400);
  const jdText = description.length <= 6000 ? description :
    [description.slice(0, 2400), excerpt, description.slice(-3196)].join('\n');
  return { focus, evidence: lines.join('\n'), jdText, jobTerms: terms.slice(0, 100) };
}
