import { summaryContext } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';

type Basics = CanonicalResume['basics'];
const fields = ['email', 'linkedin', 'github', 'website', 'phone', 'name', 'headline', 'location'] as const;
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Match against the draft at the start of this edit, never the previous keystroke.
// Replacing all fields in one pass prevents one replacement from changing another.
export function syncContactSummary(before: Basics, after: Basics, firstRole?: string) {
  const summary = before.summary;
  if (!summary) return summary;
  const values = new Map<string, string | undefined>();
  for (const field of fields) {
    const old = before[field]?.trim();
    if (!old) continue;
    const current = after[field]?.trim() ?? '';
    // Include unchanged fields so a name inside an email is never replaced separately.
    values.set(old.toLowerCase(), current === old ? undefined : current);
  }
  const alternatives = [...values.keys()].sort((a, b) => b.length - a.length).map(escapePattern);
  // Some uploads have a job title at the start of the summary but no separate headline.
  if (!before.headline?.trim() && after.headline?.trim() && firstRole?.trim()) {
    alternatives.unshift('^(?<title>' + escapePattern(firstRole.trim()) + ')');
  }
  const oldCity = before.location?.split(',')[0].trim();
  const city = after.location?.split(',')[0].trim();
  if (oldCity && oldCity !== city && oldCity !== before.location?.trim()) {
    // Only treat a shorter city reference as personal when the wording indicates residence.
    alternatives.push('(?<=\\b(?:based in|living in|located in) )(?<city>' + escapePattern(oldCity) + ')');
  }
  if (!alternatives.length) return summary;
  const pattern = new RegExp('(?<![\\p{L}\\p{N}_@])(?:' + alternatives.join('|') + ')(?![\\p{L}\\p{N}_@])', 'giu');
  return summary.replace(pattern, (match, ...args) => {
    const groups = args.at(-1);
    if (groups?.title) return after.headline?.trim() ?? match;
    if (groups?.city) return city ?? '';
    return values.get(match.toLowerCase()) ?? match;
  });
}

export function draftSummaryContext(basics: Basics, jdText: string, lines: string[], terms?: string[], keyword?: string) {
  const context = summaryContext(jdText, lines, terms, keyword);
  // Reserve space ahead of ranked work history for the current draft identity.
  const evidence = [
    basics.headline?.trim() && 'Current professional headline: ' + basics.headline.trim(),
    basics.location?.trim() && 'Current location: ' + basics.location.trim(),
    context.evidence,
  ].filter(Boolean).join('\n').slice(0, 4000);
  return { ...context, evidence };
}

export { experienceMonths } from '@jobnavigator/shared';
