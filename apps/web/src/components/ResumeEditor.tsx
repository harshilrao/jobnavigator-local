import { roleTitle } from '@jobnavigator/shared';
import { useState } from 'react';
import { syncContactSummary } from './draftSummary';
import type { CanonicalResume } from '@/lib/api';
import type { ResumeReviewSection } from './resumeReviewSections';

type Props = {
  resume: CanonicalResume;
  section: ResumeReviewSection;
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
  if (!description?.trim() && !points.length) return null;
  return (
    <label className="grid gap-1 text-sm font-medium">
      Rewrite with AI
      <select className={control + ' dark:bg-slate-900'} value="" onChange={event => onPolish(event.target.value)}>
        <option disabled value="">Choose what to rewrite</option>
        <option value={prefix + ':whole'}>Entire entry</option>
        {description?.trim() && <option value={prefix + ':description'}>Description</option>}
        {points.map(({ bullet, index }) => (
          <option key={index} value={prefix + ':' + index}>Bullet {index + 1} · {bullet.slice(0, 44)}</option>
        ))}
      </select>
    </label>
  );
}

export function Field({ label, value, onChange, rows }: {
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

export function ResumeEditor({ resume, section, disabled, onChange, onPolish }: Props) {
  // ResumeTailor keys the editor by section, so this snapshot includes earlier manual edits.
  const [initialBasics] = useState(resume.basics);
  const setBasic = (key: keyof CanonicalResume['basics'], value: string) => {
    const basics = { ...resume.basics, [key]: value };
    if (section === 'contact') {
      const first = resume.experience[0];
      basics.summary = syncContactSummary(initialBasics, basics, first && roleTitle(first.title, first.company));
    }
    onChange({ ...resume, basics });
  };
  const basicFields = [
    ['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['location', 'Location'],
    ['headline', 'Professional headline'], ['linkedin', 'LinkedIn URL'], ['github', 'GitHub URL'], ['website', 'Website URL'],
  ] as const;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4">
      <legend className="sr-only">Resume content</legend>
      {section === 'contact' && (
        <div className="grid gap-3 sm:grid-cols-2">
          {basicFields.map(([key, label]) => (
            <Field key={key} label={label} value={resume.basics[key]} onChange={value => setBasic(key, value)} />
          ))}
        </div>
      )}
      {section === 'summary' && <Field label="Professional summary" value={resume.basics.summary} rows={4}
        onChange={summary => setBasic('summary', summary)} />}
      {section === 'projects' && <section className="space-y-3" aria-label="Project entries">
        <div className="flex flex-wrap items-center gap-2">
          {resume.projects.some(project => project.description.trim() || project.highlights.some(bullet => bullet.trim())) && (
            <button type="button" className={polish} onClick={() => onPolish('projects:all')}>Humanize projects</button>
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
                <Field label="Project context (optional)" value={project.description} rows={2} onChange={description => edit({ description })} />
                <Field label="Accomplishment bullets, one per line" value={project.highlights.join('\n')} rows={3}
                  onChange={value => edit({ highlights: value.split('\n') })} />
                <Field label="Technologies, one per line" value={project.technologies.join('\n')} rows={3}
                  onChange={value => edit({ technologies: value.split('\n') })} />
                <Field label="Project URL" value={project.url} onChange={url => edit({ url })} />
                <PolishPoints prefix={`projects:${index}`} description={project.description} highlights={project.highlights} onPolish={onPolish} />
              </div>
            </details>
          );
        })}
      </section>}
      {section === 'skills' && (
        <div className="space-y-3">
          <Field label="Skills, one per line" value={resume.skills.map(skill => skill.name).join('\n')} rows={5}
            onChange={value => onChange({
              ...resume,
              skills: value.split('\n').map(name => resume.skills.find(skill => skill.name === name) ?? { name }),
            })} />
        </div>
      )}
      {section === 'education' && <section className="space-y-3" aria-label="Education entries">
        <div className="flex items-center gap-2">
          {resume.education.some(entry => entry.highlights.some(bullet => bullet.trim())) && (
            <button type="button" className={polish} onClick={() => onPolish('education:all')}>Humanize education</button>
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
              <summary className="cursor-pointer break-words font-semibold">{entry.institution || 'New education entry'}</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 sm:col-span-2"><Field label="School or college name" value={entry.institution} rows={2}
                  onChange={institution => edit({ institution: institution.replace(/\r?\n/g, ' ') })} /></div>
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
      </section>}
    </fieldset>
  );
}
