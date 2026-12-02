import type { CanonicalResume } from '@/lib/api';

type Props = {
  resume: CanonicalResume;
  disabled: boolean;
  onChange: (resume: CanonicalResume) => void;
};

const control = 'w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600';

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

export function ResumeEditor({ resume, disabled, onChange }: Props) {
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
    ['linkedin', 'LinkedIn URL'], ['github', 'GitHub URL'], ['website', 'Website URL'],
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
      {resume.experience.map((role, index) => (
        <details key={index} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <summary className="cursor-pointer font-medium">{role.title || 'Work experience'}{role.company && ' · ' + role.company}</summary>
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
          </div>
        </details>
      ))}
      <section className="space-y-3" aria-labelledby="resume-projects">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="resume-projects" className="font-medium">Projects</h4>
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
              </div>
            </details>
          );
        })}
      </section>
      <details open className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <summary className="cursor-pointer font-medium">Skills</summary>
        <div className="mt-3">
          <Field label="Skills, one per line" value={resume.skills.map(skill => skill.name).join('\n')} rows={5}
            onChange={value => onChange({
              ...resume,
              skills: value.split('\n').map(name => resume.skills.find(skill => skill.name === name) ?? { name }),
            })} />
        </div>
      </details>
      {resume.education.map((entry, index) => {
        const edit = (patch: Partial<typeof entry>) => onChange({
          ...resume, education: resume.education.map((item, position) => position === index ? { ...item, ...patch } : item),
        });
        return (
          <details key={index} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <summary className="cursor-pointer font-medium">Education · {entry.institution}</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Institution" value={entry.institution} onChange={institution => edit({ institution })} />
              <Field label="Degree" value={entry.degree} onChange={degree => edit({ degree })} />
              <Field label="Field of study" value={entry.fieldOfStudy} onChange={fieldOfStudy => edit({ fieldOfStudy })} />
              <Field label="Graduation date" value={entry.endDate} onChange={endDate => edit({ endDate })} />
            </div>
          </details>
        );
      })}
    </fieldset>
  );
}
