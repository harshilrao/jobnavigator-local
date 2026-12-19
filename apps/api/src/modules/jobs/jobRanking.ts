import { createHash } from 'node:crypto';
import { matchTarget, type CanonicalResume, type JobFilter } from '@jobnavigator/shared';
import type { FilterQuery } from 'mongoose';
import { baseMatch } from '../resumes/baseMatch';
import { Job, type JobDoc } from './job.model';

// Retain only numbers. A different owner, resume, or job revision gets a fresh score.
const scores = new Map<string, number | null>();
const cacheLimit = 10000;

export async function rankJobPage(ownerId: string, query: FilterQuery<JobDoc>, filter: JobFilter,
  resume: CanonicalResume, onlyMatches: boolean) {
  const version = createHash('sha256').update(JSON.stringify(resume)).digest('hex');
  const rows = await Job.find(query).select('updatedAt').sort({ createdAt: -1, _id: -1 }).lean();
  const ranked = rows.map(row => {
    const id = row._id.toString();
    const key = [ownerId, version, id, row.updatedAt?.getTime()].join(':');
    return { id, key, score: scores.get(key) };
  });
  const missing = ranked.filter(item => item.score === undefined);
  // Only read descriptions for new or changed jobs. Yield between batches while a scrape is active.
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    const postings = await Job.find({ ownerId, _id: { $in: batch.map(item => item.id) } })
      .select('description descriptionStatus derivedSkills isClosed').lean();
    const byId = new Map(postings.map(job => [job._id.toString(), job]));
    for (const item of batch) {
      const job = byId.get(item.id);
      if (!job) continue;
      const description = job.description?.trim();
      item.score = description && !job.isClosed && !['partial', 'blocked', 'closed'].includes(job.descriptionStatus)
        ? baseMatch(resume, description, job.derivedSkills ?? []).score : null;
      if (scores.size >= cacheLimit) scores.delete(scores.keys().next().value!);
      scores.set(item.key, item.score);
    }
  }
  // Stable sort keeps the newest posting first within ties, including unscored jobs.
  ranked.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const matchCount = ranked.filter(item => (item.score ?? -1) >= matchTarget).length;
  const total = onlyMatches ? matchCount : ranked.length;
  const offset = (filter.page - 1) * filter.limit;
  return { total, matchCount, page: ranked.slice(offset, Math.min(total, offset + filter.limit)) };
}
