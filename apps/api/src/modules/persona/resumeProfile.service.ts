import { extname } from 'node:path';
import WordExtractor from 'word-extractor';
import { CanonicalResumeSchema, residenceCountries, type CanonicalResume, type ResumeProfile, type ResumeProfileDetails } from '@jobnavigator/shared';
import { getLLMConfig } from '../ai/llm/llmClient';
import { extractText } from '../documents/document.service';
import { extractCanonicalResume } from '../resumes/tailor/resumeTailor.service';
import { getPersona, upsertPersona } from './persona.service';

const resumeImportFormats = new Map([
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
]);

const countryAliases = new Map([
  ['can', 'Canada'], ['usa', 'United States'], ['us', 'United States'],
  ['uk', 'United Kingdom'], ['ind', 'India'],
]);

function profileDetails(name: string, location = ''): ResumeProfileDetails {
  const [firstName = '', ...lastName] = name.trim().split(/\s+/);
  const locationParts = location.split(',').map(part => part.trim()).filter(Boolean);
  const lastPart = locationParts.at(-1)?.toLowerCase() ?? '';
  const country = countryAliases.get(lastPart) ?? residenceCountries.find(candidate => candidate.toLowerCase() === lastPart) ?? '';
  if (country) locationParts.pop();
  const region = locationParts.length > 1 ? locationParts.pop() ?? '' : '';
  const city = locationParts.pop() ?? '';
  return { firstName, lastName: lastName.join(' '), streetAddress: locationParts.join(', '), city, region, country };
}

export async function getResumeProfile(ownerId: string): Promise<(ResumeProfile & { ready: boolean }) | null> {
  const persona = await getPersona(ownerId);
  if (!persona) return null;
  const stored = CanonicalResumeSchema.safeParse(persona.resumeContent);
  const resume = stored.success ? stored.data : CanonicalResumeSchema.parse({
    basics: { name: persona.fullName ?? '', summary: persona.summary },
    skills: persona.skills.map(name => ({ name })),
  });
  const details = persona.resumeProfileDetails ?? profileDetails(resume.basics.name, resume.basics.location ?? '');
  return {
    details,
    resume: { ...resume, basics: {
      ...resume.basics, email: (persona.email ?? resume.basics.email) || null, phone: (persona.phone ?? resume.basics.phone) || null,
    } },
    ready: stored.success && Boolean(stored.data.basics.name.trim()),
  };
}

export async function saveResumeProfile(ownerId: string, { details, resume }: ResumeProfile): Promise<ResumeProfile & { ready: true }> {
  const fullName = [details.firstName, details.lastName].filter(Boolean).join(' ');
  const location = [details.city, details.region, details.country].filter(Boolean).join(', ');
  const canonical: CanonicalResume = {
    ...resume,
    basics: { ...resume.basics, name: fullName, location: location || null },
  };
  await upsertPersona(ownerId, {
    fullName, email: canonical.basics.email ?? '', phone: canonical.basics.phone ?? '',
    summary: canonical.basics.summary ?? '',
    skills: canonical.skills.map(skill => skill.name),
    resumeContent: canonical,
    resumeProfileDetails: details,
  });
  return { details, resume: canonical, ready: true };
}

export async function importResumeProfile(ownerId: string, file: Pick<Express.Multer.File, 'buffer' | 'originalname'>): Promise<ResumeProfile> {
  const format = resumeImportFormats.get(extname(file.originalname).toLowerCase());
  if (!format) throw Object.assign(new Error('Choose a Markdown, PDF, or Word file.'), { statusCode: 415, expose: true });

  let text: string;
  try {
    if (format === 'text/markdown') {
      text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer).replace(/^\s*#{1,6}[ \t]+/gm, '');
    } else if (format === 'application/msword') {
      const document = await new WordExtractor().extract(file.buffer);
      text = [document.getHeaders({ includeFooters: false }), document.getBody(), document.getTextboxes()].filter(Boolean).join('\n');
    } else {
      text = await extractText(Uint8Array.from(file.buffer), format, file.originalname);
    }
  } catch {
    throw Object.assign(new Error('The file could not be read. Try exporting it again as PDF, Word, or Markdown.'), { statusCode: 422, expose: true });
  }
  if (!text.trim()) {
    throw Object.assign(new Error('No readable text was found. For PDF files, use a copy with selectable text.'), { statusCode: 422, expose: true });
  }
  const config = await getLLMConfig(ownerId, 'cv_tailor');
  const resume = CanonicalResumeSchema.parse(await extractCanonicalResume(config, text.trim()));
  return { resume, details: profileDetails(resume.basics.name, resume.basics.location ?? '') };
}
