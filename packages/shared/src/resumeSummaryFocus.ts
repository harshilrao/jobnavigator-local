import { classifyJobKeywords, containsJobKeyword, findJobKeywords } from './resumeKeywords';

/** Rank only terms found in both documents. Hints help detect uncommon skills, never prove them. */
export function summaryFocus(description: string, evidence: string[], hints: string[] = [], keyword?: string) {
  const terms = findJobKeywords(description, hints);
  const priority = classifyJobKeywords(description, terms);
  const weights = { Critical: 4, High: 3, Medium: 2, Low: 1 };
  const supports = (term: string) => evidence.some(line => containsJobKeyword(line, term, true));
  const supported = terms.filter(supports).sort((a, b) =>
    weights[priority.get(b)!] - weights[priority.get(a)!]);
  const focus = keyword && supports(keyword)
    ? [keyword, ...supported.filter(term => !containsJobKeyword(term, keyword))]
    : supported;
  return { terms, focus: focus.slice(0, 4) };
}

/** Put matching lines ahead of unrelated roles before enforcing the section request limit. */
export function summaryContext(description: string, evidence: string[], hints: string[] = [], keyword?: string, original = '') {
  const { terms, focus } = summaryFocus(description, [...evidence, original], hints, keyword);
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
