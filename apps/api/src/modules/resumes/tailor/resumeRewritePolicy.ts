import { containsJobKeyword, findJobKeywords } from '@jobnavigator/shared';

export const summaryInstructions = `Write the summary in the candidate's voice, in up to three short sentences (55 words total). Lead with the documented role and relevant background. Choose one specific contribution or promotion and explain a problem the candidate solved or how they did the work. First person is welcome where natural. Use fewer sentences when evidence is thin. Avoid generic praise, keyword lists and claims about the target employer. Omit irrelevant durations. Copy any numbers you use exactly and never estimate experience or outcomes.`;

const connectiveWords = new Set('a an and as at by for from in into of on or the to using via with'.split(' '));
const negation = /\b(?:no|not|never|without|lacked?|unable)\b/i;

function claimWords(text: string): string[] {
  return (text.normalize('NFKC').toLowerCase().match(/\p{L}+/gu) ?? [])
    .filter(word => !connectiveWords.has(word))
    .map(word => {
      if (/^(?:built|developed|delivered)$/.test(word)) return 'built';
      return word.replace(/(?<=[\p{L}]{3})s$/u, '');
    });
}

export function numericClaims(text: string): string[] {
  const claims = [...text.normalize('NFKC').matchAll(
    /(?<![\p{L}\p{N}])([$€£])?\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*(%|percent\b|per cent\b|[kmbx]\b|(?:years?|months?|weeks?|days?|hours?|minutes?|users?|customers?|people|clients?)\b))?/giu,
  )];
  return claims.map(([, currency, number, unit]) => {
    const normalizedUnit = unit?.toLowerCase().replace(/^per ?cent$/, '%').replace(/(?<=[a-z])s$/, '') ?? '';
    return (currency ?? '') + String(Number(number.replace(/,/g, ''))) + normalizedUnit;
  }).sort();
}

export function isGroundedRewrite(
  original: string,
  proposed: string,
  jobKeywords: string[],
  evidence: string[],
  originalText?: string,
  field: 'summary' | 'entry' = 'entry',
): boolean {
  if (negation.test(original) && original !== proposed) return false;
  const originalClaims = numericClaims(original);
  const proposedClaims = numericClaims(proposed);
  if (field === 'summary') {
    // Allow omitting irrelevant durations, never adding or duplicating a metric.
    for (const claim of proposedClaims) {
      const index = originalClaims.indexOf(claim);
      if (index < 0) return false;
      originalClaims.splice(index, 1);
    }
  } else if (originalClaims.length !== proposedClaims.length || originalClaims.some((claim, index) => claim !== proposedClaims[index])) {
    return false;
  }

  const removesKeyword = jobKeywords.some(keyword =>
    containsJobKeyword(original, keyword) && !containsJobKeyword(proposed, keyword),
  );
  if (removesKeyword) return false;

  const proposedKeywords = findJobKeywords(proposed, jobKeywords);
  const keywordsAreGrounded = proposedKeywords.every(keyword => {
    if (!containsJobKeyword(proposed, keyword, true)) return true;
    if (containsJobKeyword(original, keyword, true)) return true;
    return evidence.some(value => containsJobKeyword(value, keyword, true))
      && (!originalText || containsJobKeyword(originalText, keyword, true));
  });
  if (!keywordsAreGrounded) return false;

  // Keep new factual wording tied to the original entry or relevant evidence.
  const groundedText = [original, ...evidence];
  const vocabulary = new Set(groundedText.flatMap(claimWords));
  for (const keyword of proposedKeywords) {
    if (!groundedText.some(text => containsJobKeyword(text, keyword, true))) continue;
    // Allow either spelling of an established job keyword.
    for (const [, phrase] of proposed.matchAll(/(?<!\S)(?=(\S+(?:\s+\S+){0,7}))/g)) {
      const words = phrase.split(/\s+/);
      while (words.length) {
        const spelling = words.join(' ');
        if (containsJobKeyword(spelling, keyword, true) && containsJobKeyword(keyword, spelling, true)) {
          for (const word of claimWords(spelling)) vocabulary.add(word);
          break;
        }
        words.pop();
      }
    }
  }
  // Narrative pronouns add no new qualification. Keep entry checks unchanged.
  if (field === 'summary') {
    vocabulary.add('i');
    vocabulary.add('my');
  }
  if (!original.trim() && evidence.length) vocabulary.add('experience');
  return claimWords(proposed).every(word => vocabulary.has(word));
}

/** User-reviewed prose may change vocabulary, while concrete claims still need supplied evidence. */
export function isFaithfulResumeEdit(original: string, facts: string, proposed: string, keyword?: string, terms: string[] = []): boolean {
  const evidence = original + '\n' + facts;
  const claims = numericClaims(proposed);
  const allowed = numericClaims(evidence);
  if (claims.some(claim => !allowed.includes(claim)) || numericClaims(original).some(claim => !claims.includes(claim))) return false;
  if (negation.test(original || facts) && !negation.test(proposed)) return false;
  if (keyword && containsJobKeyword(evidence, keyword, true) && !containsJobKeyword(proposed, keyword, true)) return false;
  return findJobKeywords(proposed, keyword ? [keyword, ...terms] : terms).every(term =>
    !containsJobKeyword(proposed, term, true) || containsJobKeyword(evidence, term, true),
  );
}
