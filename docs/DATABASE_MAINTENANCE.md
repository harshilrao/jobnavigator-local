# Database maintenance

## Review your account

Open **Settings → Database maintenance → Preview changes**. Preview reads the signed-in account's records. It does not run a search, contact Ollama or write to MongoDB.

Review the counts, keyword examples and possible duplicate groups. Duplicate detection uses listing IDs and URLs, so check the job links before deciding whether two listings represent the same position. Maintenance keeps all copies.

Select the changes you want, choose **Apply selected changes**, and confirm the summary.

| Action | Effect |
| --- | --- |
| Refresh keywords and posting details | Rebuilds skills, experience, education, benefits and requirements from the stored description. Keeps the wording and manual edits. Skips blank descriptions. |
| Remove obsolete AI score fields | Unsets only `aiScore`, `aiScoreProvider` and `aiScoredAt` on job records. |
| Archive reports | Marks older scoring versions with `archivedAt`. Contents and references stay in MongoDB. Pending reports are skipped. Archiving does not reclaim storage. |
| Label current reports | Adds the current scoring version to compatible reports that lack it. This does not generate a new score. |

A posting can need more than one action. The result counts distinct changed records. If the preview is stale, the app requests a new preview. Updates run in batches and skip records edited during the run. If interrupted, preview again to see the remaining work. A current report whose source text has changed is already excluded by the app's source checks.

## Review the database as an operator

The following command reads the database configured by `MONGODB_URI` and `MONGODB_DB_NAME`. Existing environment variables take precedence over the repository's `.env`. The default database name is `jobnavigator_local`. Check the target cluster and database before requesting changes.

```powershell
npm run db:review --workspace=apps/api
```

It reports indexes for job ordering, lookup by source and URL, and session filtering. It also checks whether the obsolete `savedsearches` collection exists and is empty. It makes no changes without explicit options.

To add the recommended missing indexes, replace `DATABASE_NAME` with the exact reviewed name. This can consume disk space and affect performance during the build. Existing indexes are retained.

```powershell
npm run db:review --workspace=apps/api -- --create-indexes --confirm-database=DATABASE_NAME
```

Removing the obsolete collection is optional. Take a backup and stop any legacy writers before doing so. The command checks emptiness immediately before dropping the collection. Those two operations are separate, so leave the collection in place if a client could still write to it. This operation removes the collection and its indexes across the entire database.

```powershell
npm run db:review --workspace=apps/api -- --drop-empty-saved-searches --confirm-database=DATABASE_NAME
```

Run the read-only review again to verify the result. Neither operator action runs during startup, searches or account maintenance.
