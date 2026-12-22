import { containsJobKeyword, postingSections, type MatchBreakdown } from '@jobnavigator/shared';
import { z } from 'zod';
import { buildScoringMessages, MatchReportSchema, type AIProvider } from './ai.provider';

const evidenceSchema = z.object({
  evidence: z.array(z.object({
    skill: z.string(), jdEvidence: z.string(), resumeEvidence: z.string().nullish(),
  })),
});

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

/** An AI-selected quote must be in the source and mention this particular skill. */
function excerpt(source: string, term: string, proposed?: string | null) {
  const quote = normalize(proposed ?? '');
  if (quote && quote.length <= 360 && normalize(source).includes(quote) && containsJobKeyword(quote, term, true)) {
    return quote;
  }
  // Keep quotes short even on old postings that had no line breaks.
  for (const line of source.split(/\r?\n|(?<=[.!?])\s+/)) {
    if (!containsJobKeyword(line, term, true)) continue;
    if (line.length <= 360) return line.trim();
    const words = line.split(/\s+/);
    for (let i = 0; i < words.length; i += 12) {
      const span = words.slice(i, i + 24).join(' ').slice(0, 360);
      if (containsJobKeyword(span, term, true)) return span;
    }
  }
  return '';
}

export async function reviewMatch(provider: AIProvider, match: MatchBreakdown, resume: string, description: string) {
  const terms = match.keywords.flatMap(item => item.terms);
  const { evidence } = await provider.structuredChat(
    buildScoringMessages(resume, postingSections(description), terms), evidenceSchema,
    { temperature: 0, maxTokens: 1800 },
  );
  return buildMatchReport(match, resume, description, evidence);
}

/** Local quotes are always available. Optional model suggestions use the same source checks. */
export function buildMatchReport(match: MatchBreakdown, resume: string, description: string,
  evidence: z.infer<typeof evidenceSchema>['evidence'] = []) {
  const { keywords, score } = match;
  const terms = keywords.flatMap(item => item.terms);
  const core = keywords.filter(item => item.category !== 'preferred');
  const matched = core.filter(item => item.matched);
  const missing = core.filter(item => !item.matched);
  const requiredSkills = keywords.map(item => {
    const term = item.matched ?? item.terms[0];
    const suggestion = evidence.find(row => row.skill.trim().toLowerCase() === term.toLowerCase());
    const resumeEvidence = item.matched ? excerpt(resume, term, suggestion?.resumeEvidence) : '';
    return {
      skill: item.keyword,
      requirement: item.category,
      jdEvidence: excerpt(description, term, suggestion?.jdEvidence),
      resumeEvidence: resumeEvidence || (item.matched ? '' : 'missing'),
      status: !item.matched ? 'missing' : item.applied ? 'met' : 'partial',
    };
  });
  const suggestions = matched.filter(item => !item.applied).map(item =>
    'If you used ' + item.matched + ' in a project, describe what you did and the result.');
  return MatchReportSchema.parse({
    matchScore: score,
    requiredSkills,
    relevantKeywords: terms,
    fitSummary: core.length
      ? 'Your resume mentions ' + matched.length + ' of ' + core.length + ' core skill groups. '
        + matched.filter(item => item.applied).length + ' appear in the experience or projects section.'
      : 'The posting has no scorable core skills.',
    cautions: missing.map(item => 'No resume evidence found for ' + item.keyword + '.'),
    suggestedImprovements: suggestions,
    rubric: score === null ? 'No ATS estimate is available for this posting.'
      : 'The saved-jobs formula gives ' + Number(match.earned.toFixed(2)) + ' of ' + match.total
        + ' weighted points. The percentage is rounded down. Preferred skills contribute at most five points.',
  });
}
