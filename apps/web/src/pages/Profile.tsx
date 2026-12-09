import { useEffect, useMemo, useState } from 'react';
import { groupResumeSkills, RESUME_SKILLS_TEXT_LIMIT, ResumeProfileSchema, residenceCountries as countries } from '@jobnavigator/shared';
import { ApplicantProfileForm } from '@/components/ApplicantProfileForm';
import { categorizeProfileSkills, getResumeProfile, importResumeProfile, saveResumeProfile, type CanonicalResume, type ResumeProfile } from '@/lib/api';
import locationCatalog from '@/lib/locationChoices.json';
import { useAutosave } from '@/lib/useAutosave';

const inputClass = 'workspace-touch-target min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-950';
const button = 'workspace-touch-target inline-flex items-center rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800';
const primary = 'workspace-touch-target rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
const remove = 'workspace-touch-target px-2 py-2 text-sm font-medium text-red-700 dark:text-red-300';
const panel = 'layer-panel min-w-0 space-y-4 p-4 sm:p-6';

const residenceCatalog: Record<string, Record<string, string[]>> = locationCatalog;
const locationCodes: Record<string, string> = { Canada: 'CAN', 'United States': 'USA', India: 'IND' };
const emptyProfile: ResumeProfile = {
  details: { firstName: '', lastName: '', streetAddress: '', city: '', region: '', country: '' },
  resume: { basics: { name: '' }, skills: [], experience: [], projects: [], education: [], certifications: [], awards: [], languages: [] },
};

type EntryField<T> = {
  key: Extract<keyof T, string>;
  label: string;
  kind?: 'long' | 'lines' | 'date' | 'url' | 'current';
};

function Field({ label, value, onChange, type = 'text', placeholder }: {
  label: string;
  value?: string | null;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}
    <input className={inputClass} type={type} value={value ?? ''} placeholder={placeholder}
      onChange={event => onChange(event.target.value)} />
  </label>;
}

function LocationField({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  const [other, setOther] = useState(false);
  if (!options.length) return <Field label={label} value={value} onChange={onChange} />;
  const custom = other || Boolean(value && !options.includes(value));
  return (
    <div className="space-y-2">
      <label className="grid gap-1 text-sm font-medium">{label}
        <select className={inputClass} value={custom ? '_other' : value} onChange={event => {
          const selected = event.target.value;
          setOther(selected === '_other');
          onChange(selected === '_other' ? '' : selected);
        }}>
          <option value="">Select {label.toLowerCase()}</option>
          {options.map(option => <option key={option}>{option}</option>)}
          <option value="_other">Other</option>
        </select>
      </label>
      {custom && <Field label={label + ' name'} value={value} onChange={onChange} />}
    </div>
  );
}

function Entries<T extends object>({ title, itemName, entries, fields, create, name, onChange }: {
  title: string;
  itemName: string;
  entries: T[];
  fields: ReadonlyArray<EntryField<T>>;
  create: () => NoInfer<T>;
  name: (item: T) => string;
  onChange: (entries: T[]) => void;
}) {
  const [editing, setEditing] = useState<number>();
  return (
    <section className={panel} aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button type="button" className={button} onClick={() => {
          setEditing(entries.length);
          onChange([...entries, create()]);
        }}>Add {itemName}</button>
      </div>
      {entries.map((entry, index) => {
        const label = name(entry) || 'New ' + itemName;
        const update = (patch: Partial<T>) => onChange(entries.map((item, at) => at === index ? { ...item, ...patch } : item));
        return (
          <div key={index} className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <h3 className="min-w-0 break-words text-sm font-semibold">{label}</h3>
              <div className="flex gap-1">
                <button type="button" className={button} aria-expanded={editing === index}
                  aria-label={(editing === index ? 'Done editing ' : 'Edit ') + label}
                  onClick={() => setEditing(editing === index ? undefined : index)}>{editing === index ? 'Done' : 'Edit'}</button>
                <button type="button" className={remove} aria-label={'Delete ' + label} onClick={() => {
                  setEditing(editing === index || editing === undefined ? undefined : editing > index ? editing - 1 : editing);
                  onChange(entries.filter((_, at) => at !== index));
                }}>Delete</button>
              </div>
            </div>
            {editing === index && (
              <div className="grid gap-3 sm:grid-cols-2">
                {fields.map(({ key, label: fieldLabel, kind }) => {
                  const value = entry[key];
                  const setValue = (next: unknown) => update({ [key]: next } as Partial<T>);
                  if (kind === 'current') {
                    return <label key={key} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={Boolean(value)}
                        onChange={event => update({ [key]: event.target.checked, ...(event.target.checked ? { endDate: '' } : {}) } as Partial<T>)} />
                      {fieldLabel}
                    </label>;
                  }
                  if (kind === 'long' || kind === 'lines') {
                    return <label key={key} className="grid gap-1 text-sm font-medium sm:col-span-2">{fieldLabel}
                      <textarea className={inputClass} rows={3} value={Array.isArray(value) ? value.join('\n') : String(value ?? '')}
                        onChange={event => setValue(kind === 'lines' ? event.target.value.split('\n') : event.target.value)} />
                    </label>;
                  }
                  return <Field key={key} label={fieldLabel} value={String(value ?? '')}
                    type={kind === 'url' ? 'url' : 'text'} placeholder={kind === 'date' ? 'YYYY or YYYY-MM' : undefined}
                    onChange={setValue} />;
                })}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Summary({ value, onChange }: { value?: string; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className={panel} aria-labelledby="profile-summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="profile-summary" className="text-lg font-semibold">Summary</h2>
        <div className="flex gap-1">
          <button type="button" aria-expanded={editing} className={button} onClick={() => setEditing(!editing)}>
            {editing ? 'Done' : value ? 'Edit summary' : 'Add summary'}
          </button>
          {value && <button type="button" className={remove} onClick={() => { onChange(''); setEditing(false); }}>Delete summary</button>}
        </div>
      </div>
      {editing ? <label className="grid gap-1 text-sm font-medium">Professional summary
        <textarea className={inputClass} rows={4} value={value ?? ''} onChange={event => onChange(event.target.value)} />
      </label> : value && <p className="whitespace-pre-wrap break-words text-sm">{value}</p>}
    </section>
  );
}

function mergeImport(current: ResumeProfile, imported: ResumeProfile): ResumeProfile {
  const { resume, details } = imported;
  const basics = Object.fromEntries(Object.entries(resume.basics).filter(([, value]) => Boolean(value)));
  return {
    ...current,
    details: {
      firstName: details.firstName || current.details.firstName,
      lastName: details.firstName ? details.lastName : current.details.lastName,
      ...(details.streetAddress || details.city || details.region || details.country ? {
        streetAddress: details.streetAddress, city: details.city, region: details.region, country: details.country,
      } : {
        streetAddress: current.details.streetAddress, city: current.details.city, region: current.details.region, country: current.details.country,
      }),
    },
    resume: {
      basics: { ...current.resume.basics, ...basics },
      skills: resume.skills.length ? resume.skills : current.resume.skills,
      experience: resume.experience.length ? resume.experience : current.resume.experience,
      projects: resume.projects.length ? resume.projects : current.resume.projects,
      education: resume.education.length ? resume.education : current.resume.education,
      certifications: resume.certifications.length ? resume.certifications : current.resume.certifications,
      awards: resume.awards?.length ? resume.awards : current.resume.awards,
      languages: resume.languages.length ? resume.languages : current.resume.languages,
    },
  };
}

function invalidLink(value?: string | null): boolean {
  if (!value) return false;
  try {
    new URL(value);
    return false;
  } catch {
    return true;
  }
}

function validateProfile(profile: ResumeProfile) {
  const { resume } = profile;
  const email = resume.basics.email?.trim() || undefined;
  const draft = { ...profile, resume: { ...resume, basics: { ...resume.basics, email } } };
  const result = ResumeProfileSchema.safeParse(draft);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { error: issue.path.at(-1) === 'email' ? 'Enter a valid email address.' : issue.message };
  }
  if ([...resume.projects, ...resume.certifications, ...(resume.awards ?? [])].some(
    entry => invalidLink(entry.url),
  )) return { error: 'Enter a complete URL for each project, achievement, or certificate link.' };
  return { draft };
}

function importError(failure: unknown): string {
  const fallback = 'Could not import the resume. Check the file and the resume AI connection.';
  const response = failure instanceof Error && /^API \d+ [^:]*: (.*)$/.exec(failure.message);
  if (response) {
    try {
      const { message, error } = JSON.parse(response[1]) as { message?: string; error?: string };
      return message || error || fallback;
    } catch { /* Use the fallback below. */ }
  }
  return fallback;
}

export function Profile() {
  const [profile, setProfile] = useState<ResumeProfile | null>(null);
  const [loadedProfile, setLoadedProfile] = useState<ResumeProfile>();
  const [busy, setBusy] = useState<'importing' | 'categorizing'>();
  const [error, setError] = useState('');
  const [reviewImport, setReviewImport] = useState(false);
  const [importVersion, setImportVersion] = useState(0);
  const [skillsInput, setSkillsInput] = useState<string>();
  const [skillsError, setSkillsError] = useState('');
  const [submittedProfile, setSubmittedProfile] = useState<ResumeProfile | null>(null);

  const load = async () => {
    setError('');
    try {
      const loaded = await getResumeProfile() ?? emptyProfile;
      setLoadedProfile(loaded);
      setProfile(loaded);
    } catch {
      setError('Could not load your saved profile.');
    }
  };
  useEffect(() => { void load(); }, []);

  const importFile = async (file: File) => {
    setBusy('importing');
    setError('');
    try {
      const imported = await importResumeProfile(file);
      setProfile(previous => previous && mergeImport(previous, imported));
      if (imported.resume.skills.length) {
        setSkillsInput(undefined);
        setSkillsError('');
      }
      setImportVersion(version => version + 1);
      setReviewImport(true);
    } catch (failure) {
      setError(importError(failure));
    } finally {
      setBusy(undefined);
    }
  };

  const { details, resume } = profile ?? emptyProfile;
  const categorizedSkills = groupResumeSkills(resume.skills)
    .map(({ category, names }) => (category ? category + ': ' : '') + names.join(', ')).join('\n');
  const skillsText = skillsInput ?? categorizedSkills;
  const unappliedSkills = Boolean(skillsInput?.trim()) && skillsInput !== categorizedSkills;
  const hasEdits = profile !== null && profile !== loadedProfile;
  const submitted = profile !== null && profile === submittedProfile;
  const preparingSkills = busy === 'categorizing' && submitted;
  const needsSave = hasEdits || (submitted && profile.ready === false);
  const validation = useMemo(() => profile ? validateProfile(profile) : undefined, [profile]);
  const validationError = hasEdits || submitted ? validation?.error : undefined;
  const autosave = useAutosave(needsSave ? validation?.draft ?? null : null, saveResumeProfile, {
    paused: reviewImport || preparingSkills,
    hasUnappliedChanges: unappliedSkills || Boolean(hasEdits && validationError),
  });
  const saving = autosave.saving || preparingSkills;
  const saveError = saving ? ''
    : autosave.failed ? 'Could not save your profile. Select Save profile to retry.'
    : validationError || (submitted ? skillsError : '');
  const saveStatus = autosave.saving ? 'Saving profile…'
    : preparingSkills ? 'Categorizing skills…'
    : saveError ? saveError
    : reviewImport ? ''
    : autosave.pending ? 'Profile changes waiting to save…'
    : autosave.saved ? 'Profile saved.'
    : submitted ? 'Profile is up to date.'
    : 'Profile edits save automatically.';
  const updateDetails = (patch: Partial<ResumeProfile['details']>) => setProfile(current => current && { ...current, details: { ...current.details, ...patch } });
  const updateResume = (patch: Partial<CanonicalResume>) => setProfile(current => current && { ...current, resume: { ...current.resume, ...patch } });
  const updateBasics = (patch: Partial<CanonicalResume['basics']>) => updateResume({ basics: { ...resume.basics, ...patch } });
  const regions = residenceCatalog[locationCodes[details.country]] ?? {};
  const cities = regions[details.region] ?? [];
  const currentCountry = details.country && !countries.includes(details.country) ? [details.country] : [];

  const categorize = async (applyImport = false) => {
    if (busy || !skillsText.trim()) return;
    setBusy('categorizing');
    setSkillsError('');
    try {
      const { skills } = await categorizeProfileSkills(skillsText.trim());
      if (!skills.length) {
        setSkillsError('No technical skills found. Try pasting a list of skills or tools you have used.');
        return;
      }
      const prior = new Map(resume.skills.map(skill => [skill.name.trim().toLowerCase(), skill]));
      updateResume({ skills: skills.map(skill => ({ ...prior.get(skill.name.toLowerCase()), ...skill })) });
      setSkillsInput(undefined);
      if (applyImport) setReviewImport(false);
    } catch {
      setSkillsError('Could not categorize skills. Check your resume AI settings and try again.');
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h1 className="workspace-heading">Profile</h1>
        <p className="workspace-subtitle">Manage the details JobNavigator uses to tailor your resumes.</p>
      </header>
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200" role="alert">{error}</p>}
      {reviewImport && <p className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200" role="status">
        Resume imported. Review the details, then select Save profile to apply them.
      </p>}
      {!profile && (error
        ? <button type="button" className={button} onClick={() => void load()}>Retry loading profile</button>
        : <p role="status" className="text-sm">Loading profile…</p>)}
      {profile && (
        <form noValidate onSubmit={event => {
          event.preventDefault();
          if (busy || autosave.saving) return;
          setSubmittedProfile(profile);
          if (!validation?.draft) return;
          if (unappliedSkills) {
            void categorize(true);
            return;
          }
          setReviewImport(false);
          autosave.saveNow();
        }}>
          <fieldset disabled={Boolean(busy)} className="min-w-0 space-y-4">
            <section className={panel} aria-labelledby="profile-import">
              <h2 id="profile-import" className="text-lg font-semibold">Import a resume</h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">Upload Markdown, PDF, or Word to review and apply its details.</p>
              <label className="grid max-w-full gap-1 text-sm font-medium">{busy === 'importing' ? 'Reading resume…' : 'Resume file'}
                <input type="file" className="workspace-touch-target min-w-0 w-full text-sm" accept=".md,.markdown,.pdf,.doc,.docx"
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void importFile(file);
                  }} />
              </label>
            </section>
            <section className={panel} aria-labelledby="profile-details">
              <h2 id="profile-details" className="text-lg font-semibold">Personal details</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="First name" value={details.firstName} onChange={firstName => updateDetails({ firstName })} />
                <Field label="Last name" value={details.lastName} onChange={lastName => updateDetails({ lastName })} />
                <Field label="Email" type="email" value={resume.basics.email} onChange={email => updateBasics({ email })} />
                <Field label="Phone" type="tel" value={resume.basics.phone} onChange={phone => updateBasics({ phone })} />
              </div>
              <h3 className="text-sm font-semibold">Current address</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Street address" value={details.streetAddress} onChange={streetAddress => updateDetails({ streetAddress })} />
                <label className="grid gap-1 text-sm font-medium">Country
                  <select className={inputClass} value={details.country}
                    onChange={event => updateDetails({ country: event.target.value, region: '', city: '' })}>
                    <option value="">Select country</option>
                    {[...currentCountry, ...countries].map(country => <option key={country}>{country}</option>)}
                  </select>
                </label>
                <LocationField key={'region-' + details.country} label="Province or state" value={details.region} options={Object.keys(regions)}
                  onChange={region => updateDetails({ region, city: '' })} />
                <LocationField key={'city-' + details.country + '-' + details.region} label="City" value={details.city} options={cities}
                  onChange={city => updateDetails({ city })} />
              </div>
            </section>
            <div key={importVersion} className="space-y-4">
              <Summary value={resume.basics.summary} onChange={summary => updateBasics({ summary })} />
              <section className={panel} aria-labelledby="profile-skills">
                <h2 id="profile-skills" className="text-lg font-semibold">Technical skills</h2>
                <textarea id="profile-skills-input" className={inputClass} rows={5} aria-labelledby="profile-skills"
                  maxLength={RESUME_SKILLS_TEXT_LIMIT} placeholder="Paste your skills or notes, e.g. Python, React, PostgreSQL, Docker"
                  value={skillsText} onChange={event => {
                    const value = event.target.value;
                    setSkillsInput(value);
                    setSkillsError('');
                    setSubmittedProfile(null);
                    if (!value.trim()) updateResume({ skills: [] });
                  }} />
                <button type="button" className={primary} disabled={!skillsText.trim() || skillsText.length > RESUME_SKILLS_TEXT_LIMIT}
                  onClick={() => { setSubmittedProfile(null); void categorize(); }}>{busy === 'categorizing' ? 'Categorizing…' : 'Auto categorize'}</button>
                {skillsError && !submitted && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{skillsError}</p>}
                {unappliedSkills && !skillsError && <p className="text-sm text-slate-600 dark:text-slate-400">
                  Save profile applies your skills changes. Use Auto categorize to preview the groups.
                </p>}
              </section>
              <Entries title="Work experience" itemName="role" entries={resume.experience} name={role => [role.title, role.company].filter(Boolean).join(' · ')}
                create={() => ({ title: '', company: '', startDate: '', current: false, description: '', highlights: [], technologies: [] })}
                onChange={experience => updateResume({ experience })}
                fields={[
                  { key: 'title', label: 'Job title' }, { key: 'company', label: 'Employer' }, { key: 'location', label: 'Location' },
                  { key: 'startDate', label: 'Start date', kind: 'date' }, { key: 'endDate', label: 'End date', kind: 'date' },
                  { key: 'current', label: 'Current role', kind: 'current' }, { key: 'description', label: 'Role description', kind: 'long' },
                  { key: 'highlights', label: 'Achievements, one per line', kind: 'lines' },
                  { key: 'technologies', label: 'Technologies, one per line', kind: 'lines' },
                ]} />
              <Entries title="Projects" itemName="project" entries={resume.projects} name={project => project.name}
                create={() => ({ name: '', description: '', highlights: [], technologies: [] })} onChange={projects => updateResume({ projects })}
                fields={[
                  { key: 'name', label: 'Project name' }, { key: 'url', label: 'GitHub or project URL', kind: 'url' },
                  { key: 'description', label: 'Description', kind: 'long' }, { key: 'highlights', label: 'Highlights, one per line', kind: 'lines' },
                  { key: 'technologies', label: 'Technologies, one per line', kind: 'lines' },
                ]} />
              <Entries title="Education" itemName="education entry" entries={resume.education} name={entry => [entry.degree, entry.institution].filter(Boolean).join(' · ')}
                create={() => ({ institution: '', degree: '', highlights: [] })} onChange={education => updateResume({ education })}
                fields={[
                  { key: 'institution', label: 'School or college' }, { key: 'degree', label: 'Degree or qualification' },
                  { key: 'fieldOfStudy', label: 'Field of study' }, { key: 'location', label: 'Location' },
                  { key: 'startDate', label: 'Start date', kind: 'date' }, { key: 'endDate', label: 'End date', kind: 'date' },
                  { key: 'highlights', label: 'Highlights, one per line', kind: 'lines' },
                ]} />
              <Entries title="Achievements and recognition" itemName="achievement" entries={resume.awards ?? []} name={entry => entry.name}
                create={() => ({ name: '', issuer: '' })} onChange={awards => updateResume({ awards })}
                fields={[
                  { key: 'name', label: 'Achievement or recognition' }, { key: 'issuer', label: 'Organization' },
                  { key: 'date', label: 'Date achieved', kind: 'date' }, { key: 'url', label: 'Related URL', kind: 'url' },
                ]} />
              <Entries title="Certificates" itemName="certificate" entries={resume.certifications} name={entry => entry.name}
                create={() => ({ name: '', issuer: '' })} onChange={certifications => updateResume({ certifications })}
                fields={[
                  { key: 'name', label: 'Certificate name' }, { key: 'issuer', label: 'Issuer' },
                  { key: 'date', label: 'Date earned', kind: 'date' }, { key: 'url', label: 'Credential URL', kind: 'url' },
                ]} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id="profile-save-status" className={saveError ? 'text-sm text-red-700 dark:text-red-300' : 'text-sm text-slate-600 dark:text-slate-400'}
                role={saveError && (submitted || autosave.failed) ? 'alert' : 'status'}>{saveStatus}</p>
              <button type="submit" className={primary} aria-describedby="profile-save-status" disabled={saving}>
                {saving ? 'Saving…' : 'Save profile'}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {profile && <ApplicantProfileForm />}
    </div>
  );
}
