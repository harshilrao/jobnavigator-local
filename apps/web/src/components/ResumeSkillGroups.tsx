import { groupResumeSkills } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';

export function ResumeSkillGroups({ skills, baseline }: {
  skills: CanonicalResume['skills'];
  baseline?: CanonicalResume['skills'];
}) {
  const groups = groupResumeSkills(skills);
  const before = baseline && new Map(groupResumeSkills(baseline).map(group =>
    [group.category.toLowerCase(), new Set(group.names.map(name => name.toLowerCase()))]));
  if (!groups.length) return <p className="text-sm text-slate-500">No skills listed.</p>;
  return (
    <dl className="space-y-2 text-sm">
      {groups.map(({ category, names }) => (
        <div key={category}>
          <dt className="font-semibold">{category || 'Other skills'}</dt>
          <dd>{names.map((name, index) => (
            <span key={name} className={before && !before.get(category.toLowerCase())?.has(name.toLowerCase())
              ? 'font-semibold text-blue-700 dark:text-blue-300' : undefined}>
              {name}{index < names.length - 1 ? ', ' : ''}
            </span>
          ))}</dd>
        </div>
      ))}
    </dl>
  );
}
