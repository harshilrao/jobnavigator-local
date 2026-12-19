import { matchTarget, resumeMatch, scanAutoResume, type AutopilotEvent, type AutopilotProgress, type CanonicalResume } from '@jobnavigator/shared';

export function event(kind: AutopilotEvent['kind'], message: string, round?: number): AutopilotEvent {
  return { at: new Date().toISOString(), kind, message, round };
}

export function record(progress: AutopilotProgress, ...events: AutopilotEvent[]) {
  const log = progress.activity ??= [];
  log.push(...events);
}

export function fieldLabel(id: string) {
  if (id === 'summary') return 'Summary';
  const match = /^(experience|projects)(\d+)(?:\.(\d+))?$/.exec(id);
  if (!match) return 'Unknown field';
  return (match[1] === 'experience' ? 'Role ' : 'Project ') + (Number(match[2]) + 1)
    + (match[3] === undefined ? ' description' : ', bullet ' + (Number(match[3]) + 1));
}

export function finishLog(p: AutopilotProgress, draft: CanonicalResume, description: string, original?: string | null) {
  const findings = scanAutoResume(draft, p.terms, undefined, undefined, { original });
  const errors = findings.filter(item => item.level === 'error').length;
  const reviews = findings.length - errors;
  const sections = [...new Set(findings.map(item => item.section))];
  const areas = sections.length ? ' in ' + sections.join(', ') : '';
  const { missing } = resumeMatch(draft, description, p.terms);
  for (const section of sections) {
    // Do not copy repeated words from the resume into the downloadable log.
    const messages = findings.filter(item => item.section === section).map(item =>
      item.message.startsWith('Repeated wording in one sentence') ? 'Repeated wording in one sentence.' : item.message);
    record(p, event('scan', 'Remaining in ' + section + ' · ' + messages.join(' ')));
  }
  if (missing.length) record(p, event('scan', 'Still missing from experience and projects (' + missing.length + ') — '
    + missing.join(', ') + '.'));
  const result = p.score === null ? 'Match unavailable.' : 'Final match ' + p.score + '%'
    + (p.score < matchTarget ? ' · ' + (matchTarget - p.score) + ' points below target.' : ' · Target met.');
  record(p,
    event('scan', 'Final checks · ' + errors + (errors === 1 ? ' error' : ' errors') + ' · '
      + reviews + (reviews === 1 ? ' review suggestion' : ' review suggestions') + areas + '.'),
    event('finished', result + ' ' + p.message));
}
