import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Job } from '../jobs/job.model';
import { addJob } from '../jobs/job.service';
import { destinationKey } from '../applications/application.service';

export const capture = z.object({
  title: z.string().trim().min(1).max(250),
  company: z.string().trim().max(200).optional(),
  description: z.string().trim().min(1).max(50000),
  url: z.string().url().max(3000).refine(s => {
    if (!URL.canParse(s)) return false;
    const url = new URL(s);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port;
  }).refine(s => !!destinationKey(s)),
  confirmed: z.literal(true),
}).strict();

export async function savePosting(ownerId: string, value: unknown) {
  const { title, company, description, url } = capture.parse(value);
  const key = destinationKey(url)!;
  const sourceJobId = createHash('sha256').update(key).digest('hex');
  const query = { ownerId, 'provenance.source': 'url', 'provenance.sourceJobId': sourceJobId };
  const existing = await Job.findOne(query).select('_id').lean();
  if (existing) return { id: String(existing._id), duplicate: true };
  try {
    const job = await addJob(ownerId, { title, company: company || undefined, description, descriptionStatus: 'complete',
      source: 'url', sourceJobId, originalUrl: url, canonicalUrl: url });
    return { id: String(job._id), duplicate: false };
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      const duplicate = await Job.findOne(query).select('_id').lean();
      if (duplicate) return { id: String(duplicate._id), duplicate: true };
    }
    throw error;
  }
}
