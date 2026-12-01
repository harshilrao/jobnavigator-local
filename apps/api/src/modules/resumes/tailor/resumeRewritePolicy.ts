import { containsJobKeyword, findJobKeywords } from '@jobnavigator/shared';

function numericClaims(text: string): string[] {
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
): boolean {
  const originalClaims = numericClaims(original);
  const proposedClaims = numericClaims(proposed);
  if (originalClaims.length !== proposedClaims.length || originalClaims.some((claim, index) => claim !== proposedClaims[index])) {
    return false;
  }

  const removesKeyword = jobKeywords.some(keyword =>
    containsJobKeyword(original, keyword) && !containsJobKeyword(proposed, keyword),
  );
  if (removesKeyword) return false;

  return findJobKeywords(proposed, jobKeywords).every(keyword => {
    if (!containsJobKeyword(proposed, keyword, true)) return true;
    if (containsJobKeyword(original, keyword, true)) return true;
    return evidence.some(value => containsJobKeyword(value, keyword, true))
      && (!originalText || containsJobKeyword(originalText, keyword, true));
  });
}
