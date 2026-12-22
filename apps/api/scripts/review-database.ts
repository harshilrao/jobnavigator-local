import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { reviewDatabase } from '../src/maintenance/database';

config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
const uri = process.env.MONGODB_URI;
const name = process.env.MONGODB_DB_NAME || 'jobnavigator_local';
const args = process.argv.slice(2);
const createIndexes = args.includes('--create-indexes');
const dropEmptySavedSearches = args.includes('--drop-empty-saved-searches');
const confirmation = '--confirm-database=' + name;
if (args.some(arg => !['--create-indexes', '--drop-empty-saved-searches', confirmation].includes(arg)) ||
  ((createIndexes || dropEmptySavedSearches) && !args.includes(confirmation))) {
  throw new Error('Run db:review without flags first. To apply changes, supply --confirm-database with the exact database name.');
}
if (!uri) throw new Error('MONGODB_URI is missing.');
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000, readPreference: 'primary' });
try {
  await client.connect();
  const result = await reviewDatabase(client.db(name), { createIndexes, dropEmptySavedSearches });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} finally {
  await client.close();
}
