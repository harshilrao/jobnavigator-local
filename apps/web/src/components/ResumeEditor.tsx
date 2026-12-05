import type { CanonicalResume } from '@/lib/api';
import { experienceHeading } from '@jobnavigator/shared';
import { ResumeSkillGroups } from './ResumeSkillGroups';

type Props = {
  resume: CanonicalResume;
  original?: CanonicalResume;
  disabled: boolean;
  onChange: (resume: CanonicalResume) => void;
  onPolish: (targetId: string) => void;
};

const control = 'w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600';
const polish = 'rounded-md border border-slate-300 px-2 py-1 text-xs font-semibold text-indigo-700 dark:border-slate-600 dark:text-indigo-300';

function PolishPoints({ prefix, highlights, description, onPolish }: {
  prefix: string; highlights: string[]; description?: string; onPolish: Props['onPolish'];
}) {
  const points = highlights.flatMap((bullet, index) => bullet.trim() ? [{ bullet, index }] : []);
  return (
    <div className="flex flex-wrap gap-2">
      {(description?.trim() || points.length > 0) && (
        <button type="button" className={polish} onClick={() => onPolish(prefix + ':whole')}>Polish whole entry</button>
      )}
      {description?.trim() && <button type="button" className={polish} onClick={() => onPolish(prefix + ':description')}>Humanize description</button>}
      {points.map(({ bullet, index }) => (
        <button type="button" className={polish} key={index} title={bullet}
          onClick={() => onPolish(prefix + ':' + index)}>Humanize bullet {index + 1}</button>
      ))}
    </div>
  );
}

function Field({ label, value, onChange, rows }: {
  label: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  rows?: number;
}) {
  const props = { value: value ?? '', onChange, className: control };
  return (
    <label className="grid gap-1 text-sm font-medium">
      {label}
      {rows
        ? <textarea rows={rows} value={props.value} className={props.className} onChange={event => props.onChange(event.target.value)} />
        : <input value={props.value} className={props.className} onChange={event => props.onChange(event.target.value)} />}
    </label>
  );
}

export function ResumeEditor({ resume, original, disabled, onChange, onPolish }: Props) {
  const setBasic = (key: keyof CanonicalResume['basics'], value: string) => {
    onChange({ ...resume, basics: { ...resume.basics, [key]: value } });
  };
  const setRole = (index: number, patch: Partial<CanonicalResume['experience'][number]>) => {
    onChange({
      ...resume,
      experience: resume.experience.map((role, position) => position === index ? { ...role, ...patch } : role),
    });
  };
  const basicFields = [
    ['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['location', 'Location'],
    ['headline', 'Professional headline'], ['linkedin', 'LinkedIn URL'], ['github', 'GitHub URL'], ['website', 'Website URL'],
  ] as const;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4">
      <legend className="mb-3 text-base font-semibold">Resume content</legend>
      <details open className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <summary className="cursor-pointer font-medium">Contact details</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {basicFields.map(([key, label]) => (
            <Field key={key} label={label} value={resume.basics[key]} onChange={value => setBasic(key, value)} />
          ))}
        </div>
      </details>
      {resume.experience.some(role => role.description?.trim() || role.highlights.some(bullet => bullet.trim())) && (
        <button type="button" className={polish} onClick={() => onPolish('experience:all')}>Polish Experience</button>
      )}
      {resume.experience.map((role, index) => (
        <details key={index} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <summary className="cursor-pointer font-medium">{Object.values(experienceHeading(role.title, role.company)).filter(Boolean).join(', ') || 'Work experience'}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Job title" value={role.title} onChange={title => setRole(index, { title })} />
            <Field label="Employer" value={role.company} onChange={company => setRole(index, { company })} />
            <Field label="Location" value={role.location} onChange={location => setRole(index, { location })} />
            <Field label="Start date" value={role.startDate} onChange={startDate => setRole(index, { startDate })} />
            <Field label="End date" value={role.endDate} onChange={endDate => setRole(index, { endDate })} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={role.current} onChange={event => setRole(index, { current: event.target.checked })} />
              Current role
            </label>
          </div>
          <div className="mt-3 space-y-3">
            <Field label="Role description" value={role.description} rows={3} onChange={description => setRole(index, { description })} />
            <Field label="Highlights, one per line" value={role.highlights.join('\n')} rows={4}
              onChange={value => setRole(index, { highlights: value.split('\n') })} />
            <Field label="Technologies, one per line" value={role.technologies.join('\n')} rows={3}
              onChange={value => setRole(index, { technologies: value.split('\n') })} />
            <PolishPoints prefix={`experience:${index}`} description={role.description} highlights={role.highlights} onPolish={onPolish} />
          </div>
        </details>
      ))}
      <section className="space-y-3" aria-labelledby="resume-projects">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="resume-projects" className="font-medium">Projects</h4>
          {resume.projects.some(project => project.description.trim() || project.highlights.some(bullet => bullet.trim())) && (
            <button type="button" className={polish} onClick={() => onPolish('projects:all')}>Polish Projects</button>
          )}
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
            onClick={() => onChange({
              ...resume, projects: [...resume.projects, { name: '', description: '', highlights: [], technologies: [] }],
            })}>
            Add project
          </button>
        </div>
        {resume.projects.length === 0 && <p className="text-sm text-slate-600 dark:text-slate-400">Add a project to include this section in your resume.</p>}
        {resume.projects.map((project, index) => {
          const edit = (patch: Partial<typeof project>) => onChange({
            ...resume, projects: resume.projects.map((item, position) => position === index ? { ...item, ...patch } : item),
          });
          return (
            <details key={index} open className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <summary className="cursor-pointer font-medium">{project.name || 'New project'}</summary>
              <div className="mt-3 space-y-3">
                <Field label="Project name" value={project.name} onChange={name => edit({ name })} />
                <Field label="Description" value={project.description} rows={3} onChange={description => edit({ description })} />
                <Field label="Highlights, one per line" value={project.highlights.join('\n')} rows={3}
                  onChange={value => edit({ highlights: value.split('\n') })} />
                <Field label="Technologies, one per line" value={project.technologies.join('\n')} rows={3}
                  onChange={value => edit({ technologies: value.split('\n') })} />
                <Field label="Project URL" value={project.url} onChange={url => edit({ url })} />
                <PolishPoints prefix={`projects:${index}`} description={project.description} highlights={project.highlights} onPolish={onPolish} />
              </div>
            </details>
          );
        })}
      </section>
      <details id="resume-skills-editor" open className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <summary className="cursor-pointer font-medium">Skills</summary>
        <div className="mt-3">
          <Field label="Skills, one per line" value={resume.skills.map(skill => skill.name).join('\n')} rows={5}
            onChange={value => onChange({
              ...resume,
              skills: value.split('\n').map(name => resume.skills.find(skill => skill.name === name) ?? { name }),
            })} />
          {original && (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div><p className="mb-2 text-xs font-semibold uppercase">Original skills</p><ResumeSkillGroups skills={original.skills} /></div>
              <div><p className="mb-2 text-xs font-semibold uppercase">Skills in draft</p><ResumeSkillGroups skills={resume.skills} baseline={original.skills} /></div>
            </div>
          )}
        </div>
      </details>
      <section className="space-y-3" aria-labelledby="resume-education">
        <div className="flex items-center justify-between gap-2">
          <h4 id="resume-education" className="font-medium">Education</h4>
          {resume.education.some(entry => entry.highlights.some(bullet => bullet.trim())) && (
            <button type="button" className={polish} onClick={() => onPolish('education:all')}>Polish Education</button>
          )}
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
            onClick={() => onChange({ ...resume, education: [...resume.education, { institution: '', degree: '', highlights: [] }] })}>
            Add education
          </button>
        </div>
        {resume.education.map((entry, index) => {
          const edit = (patch: Partial<typeof entry>) => onChange({
            ...resume, education: resume.education.map((item, position) => position === index ? { ...item, ...patch } : item),
          });
          return (
            <details key={index} open className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <summary className="cursor-pointer font-medium">{entry.institution || 'New education entry'}</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Institution" value={entry.institution} onChange={institution => edit({ institution })} />
                <Field label="Degree" value={entry.degree} onChange={degree => edit({ degree })} />
                <Field label="Field of study" value={entry.fieldOfStudy} onChange={fieldOfStudy => edit({ fieldOfStudy })} />
                <Field label="Graduation date" value={entry.endDate} onChange={endDate => edit({ endDate })} />
              </div>
              <div className="mt-3 space-y-3">
                <Field label="Education highlights, one per line" value={entry.highlights.join('\n')} rows={3}
                  onChange={value => edit({ highlights: value.split('\n') })} />
                <PolishPoints prefix={`education:${index}`} highlights={entry.highlights} onPolish={onPolish} />
              </div>
            </details>
          );
        })}
      </section>
    </fieldset>
  );
}
