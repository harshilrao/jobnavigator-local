import { z } from 'zod';
import { CanonicalResumeSchema } from './resumes';

export const RESUME_SKILLS_TEXT_LIMIT = 12000;

const countryCodes = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW';
const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
export const residenceCountries = countryCodes.split(' ').map(code => displayNames.of(code) ?? code)
  .sort((left, right) => left.localeCompare(right));

export const ResumeProfileDetailsSchema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.').max(100),
  lastName: z.string().trim().max(150),
  streetAddress: z.string().trim().max(250),
  city: z.string().trim().max(100),
  region: z.string().trim().max(100),
  country: z.string().trim().max(100),
});

export const ResumeProfileSchema = z.object({
  details: ResumeProfileDetailsSchema,
  resume: CanonicalResumeSchema,
}).superRefine(({ resume }, ctx) => {
  const required = [
    ...resume.skills.map(skill => [skill.name, 'Give each technical skill a name.']),
    ...resume.experience.map(role => [role.title.trim() && role.company.trim(), 'Enter a job title and employer for each role.']),
    ...resume.projects.map(project => [project.name, 'Give each project a name.']),
    ...resume.education.map(entry => [entry.institution.trim() && entry.degree.trim(), 'Enter a school and qualification for each education entry.']),
    ...[...resume.certifications, ...(resume.awards ?? [])].map(entry => [entry.name, 'Give each achievement or certificate a name.']),
  ];
  const missing = required.find(([value]) => !value.trim());
  if (missing) ctx.addIssue({ code: z.ZodIssueCode.custom, message: missing[1], path: ['resume'] });
});

export type ResumeProfileDetails = z.infer<typeof ResumeProfileDetailsSchema>;
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;
