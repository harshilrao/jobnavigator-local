import { expect, it } from 'vitest';
import { autopilotLimit, CanonicalResumeSchema, matchTarget, resumeMatch } from '@jobnavigator/shared';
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
  for (const text of [edit.text + ' Improved sales 80%.', edit.text + ' Used AWS.', 'Built storefronts.']) {
    const request = editRequest(run, start);
    strategies.add(request.strategy);
    const best = applyRound(run, start, request, { edits: [
      { id: 'summary', text: 'Developer with AWS.' }, { id: 'basics.name', text: 'Jane' }, { id: edit.id, text },
    ] });
    expect(best).toEqual(draft);
  }
  expect(strategies.size).toBe(3);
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
  expect(missing.run.progress.status).toBe('stalled');
  expect(missing.run.progress.activity?.at(-1)?.message).toContain('No more supported edits');
  expect(missing.draft.skills).toEqual(draft.skills);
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
  expect(run.progress.activity?.at(-1)?.message).toContain('Ollama proposed no changes');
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
