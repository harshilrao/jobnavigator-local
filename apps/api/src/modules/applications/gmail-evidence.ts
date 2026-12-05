import type { ApplicationView } from '@jobnavigator/shared';

export const gmailOutcomes = ['receipt', 'assessment', 'interview', 'offer', 'rejected', 'unclear'] as const;
export type GmailOutcome = typeof gmailOutcomes[number];

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const contains = (text: string, phrase: string) => Boolean(phrase) && (' ' + text + ' ').includes(' ' + phrase + ' ');

export function matchEmployerReply(subject: string, snippet: string, applications: ApplicationView[]) {
  const text = normalize(subject + ' ' + snippet);
  const companies = applications.filter(application => {
    const company = normalize(application.company ?? '');
    return company.length >= 3 && contains(text, company);
  });
  const roles = companies.filter(application => contains(text, normalize(application.title)));
  const matches = roles.length ? roles : companies;
  return matches.length === 1 ? matches[0]?.jobId : undefined;
}

export function classifyEmployerReply(subject: string, snippet: string): GmailOutcome {
  const text = normalize(subject + ' ' + snippet);
  if (/\b(?:will not be moving forward|won t be moving forward|not selected|other candidates|application was unsuccessful|unable to offer)\b/.test(text)) return 'rejected';
  if (/\b(?:pleased to offer you|offer of employment|formal job offer)\b/.test(text)) return 'offer';
  if (/\b(?:invite you (?:to|for) (?:an? )?interview|schedule (?:an? |your )?interview|interview invitation)\b/.test(text)) return 'interview';
  if (/\b(?:complete (?:the |an? |your )?assessment|take home assignment|coding assessment|assessment invitation)\b/.test(text)) return 'assessment';
  if (/\b(?:received your application|application received|application confirmation|thank you for applying)\b/.test(text)) return 'receipt';
  return 'unclear';
}
