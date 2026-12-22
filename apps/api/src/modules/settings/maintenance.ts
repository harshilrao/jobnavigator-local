import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Types } from 'mongoose';
import { jobMatchVersion, type MaintenanceAction, type MaintenancePreview, type MaintenanceResult } from '@jobnavigator/shared';
import { Job, type JobDoc } from '../jobs/job.model';
import { derivedFieldUpdate, keywordExtractionVersion } from '../jobs/job-description';
import { MatchReport } from '../ai/ai.model';
import { PROMPT_VERSION } from '../ai/ai.provider';
import { OriginalDocument } from '../documents/document.model';
import { GeneratedDocument } from '../resumes/resume.model';
import { Application } from '../applications/application.model';

const legacyFields = ['aiScore', 'aiScoreProvider', 'aiScoredAt'] as const;
const jobProjection = {
  updatedAt: 1, title: 1, provenance: 1, savedState: 1, description: 1, keywordExtractionVersion: 1,
  derivedSkills: 1, derivedEducation: 1, derivedExperienceYears: 1, derivedBenefits: 1, derivedRequirements: 1,
  aiScore: 1, aiScoreProvider: 1, aiScoredAt: 1,
};

// Keep identifying query parameters such as Indeed's jk. A matching title alone is too weak.
function listingKeys(provenance?: JobDoc['provenance']) {
  const keys: string[] = [];
  if (provenance?.sourceJobId?.trim()) keys.push(JSON.stringify([provenance.source, provenance.sourceJobId.trim()]));
  for (const value of [provenance?.originalUrl, provenance?.canonicalUrl]) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_.*|fbclid|gclid|trk|trackingId)$/i.test(key)) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      if (url.pathname === '/' && !url.search) continue;
      keys.push(url.origin + url.pathname.replace(/\/$/, '') + url.search + url.hash);
    } catch { /* Ignore invalid imported URLs. */ }
  }
  return new Set(keys);
}

type Change = {
  filter: { ownerId: Types.ObjectId; _id: Types.ObjectId; updatedAt: Date | { $exists: false } };
  fields: Partial<Record<MaintenanceAction, { set?: Record<string, unknown>; unset?: Record<string, ''> }>>;
};

async function inspect(owner: string) {
  const ownerId = new Types.ObjectId(owner);
  const versions = { keywords: keywordExtractionVersion, scoring: jobMatchVersion };
  const counts = { refresh: 0, legacy: 0, archive: 0, version: 0 };
  const jobs: Change[] = [];
  const reports: Change[] = [];
  const examples: MaintenancePreview['examples'] = [];
  const listings = new Map<string, MaintenancePreview['duplicates'][number]>();
  const revision = createHash('sha256').update(JSON.stringify({ ownerId, versions, prompt: PROMPT_VERSION }));
  const [resumes, applications, documents] = await Promise.all([
    OriginalDocument.countDocuments({ ownerId, documentType: 'resume', deletedAt: { $exists: false } }),
    Application.countDocuments({ ownerId }),
    GeneratedDocument.countDocuments({ ownerId }),
  ]);
  const stats = { jobs: 0, saved: 0, withoutDescription: 0, resumes, applications, documents, reports: 0, archived: 0 };
  // Use the native collection so the removed schema fields remain visible for this cleanup only.
  const cursor = Job.collection.find({ ownerId }, { projection: jobProjection, sort: { _id: 1 }, batchSize: 100 });
  for await (const row of cursor) {
    stats.jobs++;
    if (row.savedState === 'saved') stats.saved++;
    const entry = { id: String(row._id), title: row.title, source: row.provenance?.source ?? 'unknown' };
    for (const key of listingKeys(row.provenance)) {
      const group = listings.get(key);
      if (group) group.push(entry);
      else listings.set(key, [entry]);
    }
    const fields: Change['fields'] = {};
    const legacy = legacyFields.filter(key => Object.hasOwn(row, key));
    if (legacy.length) {
      counts.legacy++;
      fields.legacy = { unset: Object.fromEntries(legacy.map(key => [key, '' as const])) };
    }
    if (!row.description?.trim()) stats.withoutDescription++;
    else if (!(row.keywordExtractionVersion > keywordExtractionVersion)) {
      const update = derivedFieldUpdate(row.description);
      if (Object.entries(update.set).some(([key, value]) => !isDeepStrictEqual(row[key], value)) ||
        Object.keys(update.unset).some(key => Object.hasOwn(row, key))) {
        fields.refresh = update;
        counts.refresh++;
        if (examples.length < 5) examples.push({
          title: row.title, before: row.derivedSkills ?? [], after: update.set.derivedSkills as string[],
        });
      }
    }
    if (Object.keys(fields).length) {
      const change: Change = { filter: { _id: row._id, ownerId, updatedAt: row.updatedAt ?? { $exists: false } }, fields };
      revision.update(JSON.stringify([change, row.description, legacy.map(key => row[key])]));
      jobs.push(change);
    }
  }

  const reportCursor = MatchReport.collection.find({ ownerId }, {
    projection: { promptVersion: 1, scoringVersion: 1, archivedAt: 1, status: 1, updatedAt: 1 },
    sort: { _id: 1 }, batchSize: 100,
  });
  for await (const row of reportCursor) {
    stats.reports++;
    if (row.archivedAt) { stats.archived++; continue; }
    if (row.status === 'pending') continue;
    const fields: Change['fields'] = {};
    // Only archive known retired formats. Never downgrade a report written by a newer build.
    const version = /^(?:evidence-)?v(\d+)$/.exec(row.promptVersion ?? '');
    if (version && Number(version[1]) < jobMatchVersion) {
      fields.archive = {};
      counts.archive++;
    } else if (row.promptVersion === PROMPT_VERSION && row.scoringVersion == null) {
      fields.version = { set: { scoringVersion: jobMatchVersion } };
      counts.version++;
    } else continue;
    const change: Change = { filter: { _id: row._id, ownerId, updatedAt: row.updatedAt ?? { $exists: false } }, fields };
    revision.update(JSON.stringify([change, row.promptVersion, row.status]));
    reports.push(change);
  }
  const groups = new Map<string, MaintenancePreview['duplicates'][number]>();
  for (const group of listings.values()) {
    if (group.length > 1) groups.set(group.map(item => item.id).join(','), group);
  }
  const preview: MaintenancePreview = {
    revision: revision.digest('hex'), versions, stats, counts, examples, duplicates: [...groups.values()],
  };
  return { preview, jobs, reports };
}

export async function previewMaintenance(ownerId: string) {
  return (await inspect(ownerId)).preview;
}

async function writeBatch(collection: typeof Job.collection, changes: Change[], actions: MaintenanceAction[]) {
  let updated = 0;
  let skipped = 0;
  const now = new Date();
  for (let i = 0; i < changes.length; i += 100) {
    const writes = changes.slice(i, i + 100).flatMap(({ filter, fields }) => {
      const set: Record<string, unknown> = {};
      const unset: Record<string, ''> = {};
      for (const action of actions) {
        const patch = fields[action];
        if (!patch) continue;
        if (action === 'archive') set.archivedAt = now;
        Object.assign(set, patch.set);
        Object.assign(unset, patch.unset);
      }
      if (!Object.keys(set).length && !Object.keys(unset).length) return [];
      const update = { $set: { ...set, updatedAt: now }, ...(Object.keys(unset).length ? { $unset: unset } : {}) };
      return [{ updateOne: { filter, update } }];
    });
    if (!writes.length) continue;
    const result = await collection.bulkWrite(writes, { ordered: false });
    updated += result.modifiedCount;
    skipped += writes.length - result.matchedCount;
  }
  return { updated, skipped };
}

export async function applyMaintenance(ownerId: string, revision: string, actions: MaintenanceAction[]): Promise<MaintenanceResult | null> {
  // Never accept update expressions, document IDs or owners from the browser.
  const plan = await inspect(ownerId);
  if (plan.preview.revision !== revision) return null;
  const jobs = await writeBatch(Job.collection, plan.jobs, actions);
  const reports = await writeBatch(MatchReport.collection, plan.reports, actions);
  return { jobsUpdated: jobs.updated, reportsUpdated: reports.updated, skipped: jobs.skipped + reports.skipped };
}
