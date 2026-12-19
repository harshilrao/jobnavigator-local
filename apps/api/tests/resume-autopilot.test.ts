import { expect, it } from 'vitest';
import { autopilotLimit, CanonicalResumeSchema, matchTarget, resumeMatch, scanAutoResume } from '@jobnavigator/shared';
import { applyRound, editRequest, prepareRun } from '../src/modules/resumes/autopilot/optimizer';

const draft = CanonicalResumeSchema.parse({
  basics: { name: 'Morgan', email: 'm@example.com', summary: 'Developer building storefronts with HTML. Tested checkout changes. Updated the site.' },
  skills: [{ name: 'HTML', category: 'Web' }], education: [], languages: [], certifications: [], projects: [],
  experience: [{ company: 'Shop', title: 'Developer', startDate: '2020', current: true, description: '',
    highlights: ['Built HTML storefronts and tested checkout changes.'], technologies: [] }],
});
const jd = 'Required: HTML, Quality assurance';
const edit = { id: 'experience0.0', text: 'Built HTML storefronts and performed quality assurance on checkout changes.' };

it('edits only the selected field, rescans it, and stops as soon as the shared target is reached', () => {
  const { run, draft: start } = prepareRun('run', draft, jd, []);
  expect(run.progress).toMatchObject({ status: 'running', section: 'experience', focus: ['Quality assurance'] });
  const request = editRequest(run, start);
  expect(request.fields[0].useTerms).toEqual(['Quality assurance']);
  const best = applyRound(run, start, request, { edits: [edit] });
  expect(run.progress.status).toBe('target');
  expect(run.progress.score).toBeGreaterThanOrEqual(matchTarget);
  expect(run.progress.score).toBe(resumeMatch(best, jd, []).score);
  expect(best.experience[0].highlights).toEqual([edit.text]);
  expect(run.baseline).toEqual(draft);
  expect(start.experience[0].highlights).not.toEqual([edit.text]);
  expect(applyRound(run, best, request, { edits: [edit] })).toBe(best);
  expect(run.progress.history).toHaveLength(1);
  const log = run.progress.activity!;
  expect(log.find(item => item.kind === 'accepted')).toMatchObject({
    round: 1, message: expect.stringMatching(/Role 1, bullet 1.*58% → 91%.*Quality assurance/),
  });
  expect(log.at(-2)?.message).toMatch(/Final checks.*review suggestions/);
  expect(log.at(-1)).toMatchObject({ kind: 'finished', message: expect.stringContaining('Target met') });
  expect(log.every(entry => Number.isFinite(Date.parse(entry.at)))).toBe(true);
  expect(JSON.stringify(log)).not.toContain(edit.text);
  expect(JSON.stringify(log)).not.toContain(draft.basics.email);
});

it('rejects out-of-scope edits, unsupported tools and metrics and stops after three unsuccessful strategies', () => {
  const { run, draft: start } = prepareRun('run', draft, jd + ', AWS', []);
  const strategies = new Set<string>();
  for (const text of [edit.text + ' Improved sales 80%.', edit.text + ' Used AWS.', 'Developer building storefronts.']) {
    const request = editRequest(run, start);
    strategies.add(request.strategy);
    const id = request.fields[0].id;
    const best = applyRound(run, start, request, { edits: [
      { id: 'basics.name', text: 'Jane' }, { id, text }, { id, text: 'Developer with AWS.' },
    ] });
    expect(best).toEqual(draft);
  }
  expect(strategies.size).toBe(3);
  expect(run.progress.history[2]).toMatchObject({ section: 'summary', review: true });
  expect(run.progress.status).toBe('stalled');
  expect(run.progress.score).toBe(run.progress.initialScore);
  const log = run.progress.activity!.map(entry => entry.message).join('\n');
  expect(log).toContain('numbers could not be verified');
  expect(log).toContain('did not support “AWS”');
  expect(log).toContain('remove the existing term “HTML”');
  expect(log).toContain('3 consecutive rounds');
  expect(log).not.toContain('Jane');
});

it('rotates between useful sections, retains a previous gain and enforces the round limit', () => {
  const base = { ...draft, basics: { ...draft.basics, summary: 'Developer building storefronts.' } };
  const { run, draft: start } = prepareRun('run', base, jd + ', Kubernetes', []);
  const best = applyRound(run, start, editRequest(run, start), { edits: [edit] });
  expect(run.progress.score).toBeGreaterThan(run.progress.initialScore!);
  expect(run.progress.section).toBe('summary');
  run.progress.history = Array.from({ length: autopilotLimit - 1 }, () => run.progress.history[0]);
  expect(applyRound(run, best, editRequest(run, best), { edits: [] })).toBe(best);
  expect(run.progress.status).toBe('limit');
  expect(best.experience[0].highlights[0]).toBe(edit.text);
});

it('skips unscorable and on-target drafts and does not add unsupported skills to meet a threshold', () => {
  expect(prepareRun('run', draft, '', []).run.progress.status).toBe('unscored');
  const done = prepareRun('run', draft, 'Required: HTML', []);
  expect(done.run.progress.status).toBe('target');
  expect(done.run.progress.history).toEqual([]);
  expect(done.run.progress.activity?.at(-1)?.message).toContain('No rewrite needed');
  const missing = prepareRun('run', draft, 'Required: HTML, AWS, Kubernetes', []);
  const request = editRequest(missing.run, missing.draft);
  expect(request.review?.gaps).toEqual(['AWS', 'Kubernetes']);
  expect(request.fields[0].useTerms).toEqual([]);
  let best = applyRound(missing.run, missing.draft, request, { edits: [{ id: request.fields[0].id, text: 'Developer with HTML and AWS.' }] });
  expect(missing.run.progress.status).toBe('running');
  best = applyRound(missing.run, best, editRequest(missing.run, best), { edits: [] });
  expect(missing.run.progress.status).toBe('stalled');
  expect(missing.run.progress.activity?.at(-1)?.message).toContain('Ollama reviewed');
  expect(best).toEqual(draft);
});

it('reviews the flagged experience and summary on a 42% draft even without a direct keyword edit', () => {
  const covered = ['HTML', 'CSS', 'SQL', 'Excel', 'JavaScript', 'PHP', 'Python', 'Jira', 'Agile', 'Linux', 'React', 'Git', 'WordPress'];
  const absent = ['Customer service', 'Microsoft Access', 'MySQL', 'Oracle', 'Problem solving', 'Quality assurance',
    'Redis', 'Salesforce', 'SAP', 'Selenium', 'Tableau', 'Technical documentation', 'Testing', 'Unit testing'];
  const description = 'Required: ' + [...absent, ...covered.slice(0, 3)].join(', ')
    + '.\nResponsibilities: Excel, Vue, Website maintenance.\nPreferred: ' + covered.slice(4).join(', ') + '.\nA degree is required.';
  const base = {
    ...draft, basics: { ...draft.basics, summary: 'Developer working with HTML, CSS, SQL, Excel, JavaScript, PHP and Python.' },
    skills: [...covered.filter(name => name !== 'Excel'), 'Excel'].map(name => ({ name, category: 'Web' })),
    experience: [{ ...draft.experience[0], technologies: covered, highlights: [
      'I built storefronts with HTML and CSS and maintained checkout reports.',
      'Responsible for updating sales reports and reviewing checkout records.',
    ] }],
  };
  const { run, draft: start } = prepareRun('run', base, description, []);
  expect(run.progress).toMatchObject({ status: 'running', initialScore: 42, section: 'experience', review: true });
  expect(run.progress.terms).toHaveLength(29);
  expect(run.progress.history).toEqual([]);
  expect(scanAutoResume(start, run.progress.terms)).toHaveLength(5);
  const request = editRequest(run, start);
  expect(request.review?.gaps).toHaveLength(16);
  expect(request.review?.checks).toHaveLength(2);
  expect(run.progress.activity?.at(-1)?.kind).toBe('queued');
  const best = applyRound(run, start, request, { edits: [
    { id: 'experience0.0', text: 'Built storefronts with HTML and CSS and maintained checkout reports.' },
    { id: 'experience0.1', text: 'Updated sales reports and verified checkout records.' },
  ] });
  expect(best.experience[0].highlights[1]).toBe('Updated sales reports and reviewed checkout records.');
  expect(run.progress.activity).toContainEqual(expect.objectContaining({
    kind: 'accepted', message: expect.stringContaining('Wording only'),
  }));
  expect(run.progress).toMatchObject({ score: 42, section: 'summary', review: true });
  expect(scanAutoResume(best, run.progress.terms)).toHaveLength(3);
  expect(run.progress.activity?.filter(entry => entry.message.includes('Cleared 1 watcher issue'))).toHaveLength(2);
  const summary = editRequest(run, best);
  expect(summary.review?.checks).toHaveLength(3);
  expect(applyRound(run, best, summary, { edits: [] })).toBe(best);
  expect(run.progress.status).toBe('stalled');
  expect(run.progress.activity?.at(-1)?.message).toContain('Final match 42%');
  const log = run.progress.activity!.map(entry => entry.message).join('\n');
  expect(log).toMatch(/Remaining in summary.*three sentences/);
  expect(log).toMatch(/Still missing.*\(16\).*Customer service.*Website maintenance/);
});

it('recognizes equivalent work in the relevant bullet without inferring specific tools', () => {
  const base = { ...draft, experience: [{ ...draft.experience[0], highlights: [
    'Assisted customers with checkout issues and resolved billing errors.',
    'Never assisted customers with website updates.',
  ] }] };
  const description = 'Required: Customer service, Problem solving, Oracle, MySQL, Microsoft Access';
  const { run, draft: start } = prepareRun('run', base, description, []);
  const request = editRequest(run, start);
  expect(request.fields).toHaveLength(1);
  expect(request.fields[0].useTerms).toEqual(['Customer service', 'Problem solving']);
  const best = applyRound(run, start, request, { edits: [{
    id: edit.id, text: 'Provided customer service for checkout issues and applied problem-solving skills to billing errors.',
  }] });
  expect(run.progress.score).toBeGreaterThan(run.progress.initialScore!);
  expect(resumeMatch(best, description, run.progress.terms).missing.sort()).toEqual(['Microsoft Access', 'MySQL', 'Oracle']);
});

it('rejects a wording fix that loses concrete details at the same score', () => {
  const base = { ...draft, experience: [{ ...draft.experience[0], highlights: ['Built HTML storefronts. I maintained checkout reports.'] }] };
  const { run, draft: start } = prepareRun('run', base, 'Required: HTML, Oracle', []);
  expect(run.progress.review).toBe(true);
  expect(applyRound(run, start, editRequest(run, start), {
    edits: [{ id: edit.id, text: 'Built HTML storefronts and maintained reports.' }],
  })).toBe(start);
  expect(run.progress.activity?.some(entry => entry.message.includes('drop original details'))).toBe(true);
});

it('explains rejected edits even when the wording changed and the score stayed flat', () => {
  const { run, draft: start } = prepareRun('run', draft, jd, []);
  const request = editRequest(run, start);
  const best = applyRound(run, start, request, { edits: [{ id: edit.id, text: 'Tested checkout changes and built HTML storefronts.' }] });
  expect(best).toEqual(start);
  expect(run.progress.activity).toContainEqual(expect.objectContaining({
    kind: 'skipped', message: expect.stringContaining('match stayed at 58%'),
  }));
  applyRound(run, best, editRequest(run, best), { edits: [] });
  expect(run.progress.activity?.at(-2)?.message).toContain('Ollama proposed no changes');
  expect(run.progress.activity?.at(-1)?.message).toContain('Two attempts made no progress');
});

it('prioritizes tools used on projects without moving experience between employers', () => {
  const base = { ...draft, projects: [{ name: 'Dashboard', description: '', highlights: ['Tested SQL reports for the team.'], technologies: ['SQL'], url: null }] };
  const { run, draft: start } = prepareRun('run', base, 'Required: SQL, Quality assurance, HTML, Kubernetes', []);
  expect(start.skills.map(skill => skill.name)).toContain('SQL');
  expect(start.skills.map(skill => skill.name)).not.toContain('Kubernetes');
  const request = editRequest(run, start);
  const rejected = applyRound(run, start, request, { edits: [{ ...edit, text: edit.text + ' Used SQL.' }] });
  expect(rejected).toBe(start);
  expect(run.progress.section).toBe('projects');
  const best = applyRound(run, start, editRequest(run, start), {
    edits: [{ id: 'projects0.0', text: 'Performed quality assurance on SQL reports for the team.' }],
  });
  expect(best.projects[0].highlights[0]).toContain('quality assurance');
  expect(best.experience).toEqual(draft.experience);
});
