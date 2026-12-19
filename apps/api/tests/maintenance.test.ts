import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { MongoClient } from 'mongodb';
import { Types } from 'mongoose';
import { jobMatchVersion, type MaintenancePreview } from '@jobnavigator/shared';
import { createApp } from '../src/app';
import { signAccessToken } from '../src/config/auth';
import { closeDB, connectDB } from '../src/config/mongodb';
import { reviewDatabase } from '../src/maintenance/database';
import { Job } from '../src/modules/jobs/job.model';
import { MatchReport } from '../src/modules/ai/ai.model';
import { PROMPT_VERSION } from '../src/modules/ai/ai.provider';
import { keywordExtractionVersion } from '../src/modules/jobs/job-description';
import { applyMaintenance, previewMaintenance } from '../src/modules/settings/maintenance';

const ownerId = new Types.ObjectId();
const owner = String(ownerId);
const uri = process.env.MONGODB_URI ?? '';
const isolated = /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) && process.env.MONGODB_DB_NAME?.startsWith('jobnavigator_test_');
const server = createServer(createApp());
let base: string;
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  base = 'http://127.0.0.1:' + address.port + '/api/settings/maintenance/';
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

function request(body?: object) {
  const token = signAccessToken({ sub: owner, email: 'example@example.invalid' });
  return fetch(base + (body ? 'apply' : 'preview'), {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body && JSON.stringify(body),
  });
}

it('requires authentication, preview, confirmation and allowlisted actions', async () => {
  expect((await fetch(base + 'preview')).status).toBe(401);
  const input = { actions: ['archive'], revision: 'a'.repeat(64) };
  expect((await request(input)).status).toBe(400);
  expect((await request({ ...input, confirmed: true, ownerId: owner })).status).toBe(400);
  expect((await request({ ...input, confirmed: true, actions: ['drop'] })).status).toBe(400);
  expect((await request({ confirmed: true, actions: ['archive'] })).status).toBe(400);
});

describe.runIf(!!isolated)('maintenance on a disposable local test database', () => {
  beforeAll(connectDB);
  afterAll(closeDB);

  it('previews without writing, detects duplicate URLs, checks revisions and preserves the owner’s records', async () => {
    const description = 'Required: Salesforce, Apex and SOQL';
    const old = {
      ownerId, title: 'Developer', description, descriptionEdited: true, savedState: 'saved',
      derivedSkills: ['rest'], derivedEducation: 'degree', derivedExperienceYears: '3+ years',
      aiScore: 83, aiScoreProvider: 'ollama', aiScoredAt: new Date(), updatedAt: new Date(123),
      provenance: { source: 'indeed', originalUrl: 'https://ca.indeed.com/viewjob?jk=abc' },
    };
    const other = new Types.ObjectId();
    const jobId = new Types.ObjectId();
    const second = new Types.ObjectId();
    await Job.collection.insertMany([
      { ...old, _id: jobId },
      { ...old, _id: second, provenance: { ...old.provenance, originalUrl: old.provenance.originalUrl + '&utm_source=feed' } },
      { ...old, _id: new Types.ObjectId(), ownerId: other },
      { _id: new Types.ObjectId(), ownerId, title: 'Developer', provenance: { source: 'manual' } },
    ]);
    const report = { jobId, ownerId, resumeId: new Types.ObjectId(), modelName: 'model', updatedAt: new Date(111),
      status: 'complete', promptVersion: 'v1', matchScore: 40, matchReport: { fitSummary: 'Keep this report' } };
    await MatchReport.collection.insertMany([
      report, { ...report, promptVersion: PROMPT_VERSION }, { ...report, modelName: 'pending', status: 'pending' },
      { ...report, modelName: 'next', promptVersion: 'evidence-v999' }, { ...report, ownerId: other },
    ]);
    const initial = await Job.collection.findOne({ _id: jobId });
    const preview: MaintenancePreview = await (await request()).json();
    expect(preview.stats).toMatchObject({ jobs: 3, saved: 2, withoutDescription: 1, reports: 4, archived: 0 });
    expect(preview.counts).toEqual({ refresh: 2, legacy: 2, archive: 1, version: 1 });
    expect(preview.duplicates).toHaveLength(1);
    expect(preview.duplicates[0].map(j => j.id)).toEqual([String(jobId), String(second)]);
    expect(preview.examples[0].after).toContain('apex');
    expect(await Job.collection.findOne({ _id: jobId })).toEqual(initial);
    expect(await MatchReport.collection.countDocuments({ ownerId, archivedAt: { $exists: true } })).toBe(0);
    expect(await applyMaintenance(String(other), preview.revision, ['refresh'])).toBeNull();
    await Job.collection.updateOne({ _id: second }, { $set: { updatedAt: new Date(), description: 'Required: SQL' } });
    expect((await request({ revision: preview.revision, actions: ['legacy'], confirmed: true })).status).toBe(409);
    expect(await Job.collection.findOne({ _id: jobId })).toEqual(initial);
    const latest = await previewMaintenance(owner);
    expect(await applyMaintenance(owner, latest.revision, ['refresh'])).toMatchObject({ jobsUpdated: 2, reportsUpdated: 0 });
    const refreshed = await Job.collection.findOne({ _id: jobId });
    expect(refreshed).toMatchObject({ description, descriptionEdited: true, savedState: 'saved', aiScore: 83,
      keywordExtractionVersion, derivedSkills: expect.arrayContaining(['apex', 'soql']) });
    expect(refreshed).not.toHaveProperty('derivedEducation');
    expect(refreshed).not.toHaveProperty('derivedExperienceYears');
    const revision = (await previewMaintenance(owner)).revision;
    const response = await request({ revision, actions: ['legacy', 'archive', 'version'], confirmed: true });
    expect(await response.json()).toEqual({ jobsUpdated: 2, reportsUpdated: 2, skipped: 0 });
    const final = await previewMaintenance(owner);
    expect(final.counts).toEqual({ refresh: 0, legacy: 0, archive: 0, version: 0 });
    expect(final.stats).toMatchObject({ jobs: 3, reports: 4, archived: 1 });
    expect(await MatchReport.collection.findOne({ ownerId, archivedAt: { $exists: true } })).toMatchObject({
      matchScore: 40, matchReport: report.matchReport, promptVersion: 'v1',
    });
    expect(await MatchReport.collection.findOne({ ownerId, promptVersion: PROMPT_VERSION })).toMatchObject({ scoringVersion: jobMatchVersion });
    expect(await Job.collection.findOne({ ownerId: other })).toMatchObject({ aiScore: 83, derivedSkills: ['rest'] });
    expect(await MatchReport.collection.findOne({ ownerId: other })).not.toHaveProperty('archivedAt');
  });

  it('only creates requested indexes and refuses to drop a nonempty legacy collection', async () => {
    const client = new MongoClient(uri);
    const db = client.db('jobnavigator_test_indexes_' + owner);
    try {
      await db.createCollection('jobs');
      const old = await db.createCollection('savedsearches');
      expect((await reviewDatabase(db)).savedSearches).toBe('empty, retained');
      expect(await db.collection('jobs').indexes()).toHaveLength(1);
      await old.insertOne({ ownerId });
      expect((await reviewDatabase(db, { createIndexes: true, dropEmptySavedSearches: true })).savedSearches).toContain('contains records');
      expect(await old.countDocuments()).toBe(1);
      expect((await reviewDatabase(db)).indexes.every(item => item.status === 'present')).toBe(true);
      await old.deleteOne({ ownerId });
      expect((await reviewDatabase(db, { dropEmptySavedSearches: true })).savedSearches).toBe('empty, removed');
      expect((await reviewDatabase(db)).savedSearches).toBe('absent');
    } finally { await client.close(); }
  });
});
