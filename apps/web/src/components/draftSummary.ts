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

// Count distinct calendar months. Year-only dates cannot establish a reliable duration.
export function experienceMonths(roles: CanonicalResume['experience'], now = new Date()) {
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const month = (date = '') => {
    const numeric = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(date.trim());
    const named = /^([a-z]{3,9})\.?\s+(\d{4})$/i.exec(date.trim());
    const year = Number(numeric?.[1] ?? named?.[2]);
    const index = numeric ? Number(numeric[2]) - 1 :
      'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(named?.[1].toLowerCase().slice(0, 3) ?? '');
    return year >= 1900 && index >= 0 && index < 12 ? year * 12 + index : NaN;
  };
  const months = new Set<number>();
  for (const entry of roles) {
    const end = entry.current || /^(present|current|now)$/i.test(entry.endDate ?? '') ? current : month(entry.endDate ?? '');
    for (let at = month(entry.startDate ?? ''); at <= Math.min(current, end); at++) months.add(at);
  }
  return months.size || undefined;
}
