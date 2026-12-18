// Count distinct calendar months. Year-only dates cannot establish a reliable duration.
export function experienceMonths(roles: Array<{ startDate?: string | null; endDate?: string | null; current: boolean }>, now = new Date()) {
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const month = (date = '') => {
    const numeric = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(date.trim());
    const monthFirst = /^(\d{1,2})[/-](\d{4})$/.exec(date.trim());
    const named = /^([a-z]{3,9})\.?\s+(\d{4})$/i.exec(date.trim());
    const year = Number(numeric?.[1] ?? monthFirst?.[2] ?? named?.[2]);
    const number = numeric?.[2] ?? monthFirst?.[1];
    const index = number ? Number(number) - 1 :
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
