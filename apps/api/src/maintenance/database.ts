import type { Db } from 'mongodb';

// These indexes are optional. Never build them as a side effect of API startup or an account preview.
const recommendations = [
  { collection: 'jobs', name: 'owner_newest', key: { ownerId: 1, createdAt: -1, _id: -1 } },
  { collection: 'jobs', name: 'owner_source_url', key: { ownerId: 1, 'provenance.source': 1, 'provenance.originalUrl': 1 } },
  { collection: 'scrapeevents', name: 'owner_session_job', key: { ownerId: 1, sessionId: 1, type: 1, jobId: 1 } },
] as const;

export async function reviewDatabase(db: Db, options: { createIndexes?: boolean; dropEmptySavedSearches?: boolean } = {}) {
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  const exists = (name: string) => collections.some(item => item.name === name && item.type === 'collection');
  const indexes = [];
  for (const { collection, name, key } of recommendations) {
    if (!exists(collection)) continue;
    const target = db.collection(collection);
    const current = await target.listIndexes().toArray();
    const present = current.some(index => !index.hidden && !index.partialFilterExpression &&
      JSON.stringify(index.key) === JSON.stringify(key));
    let status = present ? 'present' : 'recommended';
    if (!present && current.some(index => index.name === name)) status = 'name conflict, skipped';
    if (status === 'recommended' && options.createIndexes) {
      await target.createIndex(key, { name });
      status = 'created';
    }
    indexes.push({ collection, name, key, status });
  }
  let savedSearches = 'absent';
  if (exists('savedsearches')) {
    const old = db.collection('savedsearches');
    const record = await old.findOne({}, { projection: { _id: 1 } });
    savedSearches = record ? 'contains records, retained' : 'empty, retained';
    if (!record && options.dropEmptySavedSearches) {
      await old.drop();
      savedSearches = 'empty, removed';
    }
  }
  return { database: db.databaseName, indexes, savedSearches };
}
