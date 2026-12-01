import { containsJobKeyword } from '@jobnavigator/shared';

/**
 * Extract derived fields from job description text.
 * These are clearly labelled as DERIVED and not employer-verified.
 */
export function extractDerivedFields(description?: string): {
  derivedSkills: string[];
  derivedExperienceYears?: string;
  derivedEducation?: string;
  derivedBenefits: string[];
  derivedRequirements: string[];
} {
  const result = {
    derivedSkills: [] as string[],
    derivedExperienceYears: undefined as string | undefined,
    derivedEducation: undefined as string | undefined,
    derivedBenefits: [] as string[],
    derivedRequirements: [] as string[],
  };

  if (!description) return result;

  const text = description.toLowerCase();

  // Common skill keywords to look for
  const skillKeywords = [
    'javascript', 'typescript', 'python', 'java', 'c++', 'c#', 'go', 'rust', 'ruby', 'php',
    'react', 'angular', 'vue', 'svelte', 'next.js', 'nuxt', 'node.js', 'express', 'django',
    'flask', 'spring', 'rails', 'laravel', 'aws', 'azure', 'gcp', 'docker', 'kubernetes',
    'terraform', 'ansible', 'jenkins', 'gitlab', 'github', 'ci/cd', 'sql', 'nosql', 'mongodb',
    'postgresql', 'mysql', 'redis', 'elasticsearch', 'kafka', 'rabbitmq', 'graphql', 'rest',
    'microservices', 'agile', 'scrum', 'kanban', 'jira', 'confluence', 'testing', 'jest',
    'cypress', 'playwright', 'selenium', 'tdd', 'bdd', 'machine learning', 'ai', 'data science',
    'pandas', 'numpy', 'tensorflow', 'pytorch', 'spark', 'hadoop', 'airflow', 'dbt',
  ];

  // Extract skills mentioned in description
  for (const skill of skillKeywords) {
    if (containsJobKeyword(text, skill, true)) {
      result.derivedSkills.push(skill);
    }
  }

  // Extract experience years (e.g., "5 years", "3+ years", "2-5 years")
  const experienceMatch = text.match(/(\d+\+?\s*(?:-|to)\s*\d+\s*years?|\d+\+?\s*years?)/i);
  if (experienceMatch) {
    result.derivedExperienceYears = experienceMatch[1].trim();
  }

  // Extract education requirements
  const educationKeywords = [
    'bachelor', 'master', 'phd', 'doctorate', 'degree', 'diploma', 'certification',
    'associate', 'bs', 'ms', 'ba', 'ma',
  ];
  for (const edu of educationKeywords) {
    if (text.includes(edu)) {
      result.derivedEducation = edu;
      break;
    }
  }

  // Extract benefits
  const benefitKeywords = [
    'health insurance', 'dental', 'vision', '401k', '401(k)', 'pension', 'rrsp',
    'paid time off', 'pto', 'vacation', 'sick leave', 'parental leave',
    'remote work', 'flexible hours', 'work from home', 'wfh', 'hybrid',
    'learning budget', 'education stipend', 'conference', 'training',
    'stock options', 'equity', 'bonus', 'profit sharing',
    'gym', 'wellness', 'mental health', 'therapy',
  ];
  for (const benefit of benefitKeywords) {
    if (text.includes(benefit)) {
      result.derivedBenefits.push(benefit);
    }
  }

  // Extract requirements (look for "requirements", "qualifications", "must have" sections)
  const reqSection = text.match(/(?:requirements?|qualifications?|must have|should have|we need)[:\s]*([^.]*(?:\.[^.]*){0,10})/i);
  if (reqSection && reqSection[1]) {
    const reqText = reqSection[1].trim();
    // Split by bullet points or semicolons
    const items = reqText.split(/[•*;\n-]/).map(s => s.trim()).filter(s => s.length > 10 && s.length < 200);
    result.derivedRequirements = items.slice(0, 10); // Limit to 10
  }

  return result;
}
