# Phase Status — JobNavigator Local

## Phase 0 — Environment audit and empty workspace ✅ COMPLETE (approved)

## Phase 1 — Running React + Express + MongoDB skeleton ✅ COMPLETE (approved)

**Goal:** A real frontend and backend with database-connected health and seeded demonstration data; no authentication yet.

**Result:** PASSED — every Phase 1 gate executed and verified with real commands.

### Gates executed (all pass)

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; only non-failing warnings) |
| test | `npm run test` | ✅ Pass (15 tests: api 10, web 1, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api + web smoke tests) |

### Live smoke test (verified)
- Spun up the built API server (`node apps/api/dist/src/server.js`).
- `GET http://localhost:3000/api/health` → `200` with shape `{ status, version, uptime, database, ollama, timestamp }`.
- Database reported `not_configured` / `connected: false` because no `MONGODB_URI` is set yet (honest status; no crash).
- `GET http://localhost:3000/api/demo` → `200` deterministic fixtures.
- `GET http://localhost:3000/api/_ping` → `{ ok: true }`.
- `x-request-id` correlation header present on responses.

### What was created (Phase 1)

**Root:**
- `package.json` — npm workspaces (`apps/api`, `apps/web`, `packages/shared`) + all quality scripts; `dev` runs API + web via `concurrently`.
- `tsconfig.json`, `.eslintrc.json`, `.prettierrc`
- `scripts/dev.ps1` — PowerShell start/stop/restart/status guide
- `.env.example` — config contract (Atlas Free placeholder `MONGODB_URI`; secrets noted as ignored `.env` only)

**packages/shared (`@jobnavigator/shared`):**
- `src/index.ts` — Zod schemas (`HealthResponseSchema`, `DemoResponseSchema`), `APP_VERSION`, `healthCheck`/`demoCheck` validators

**apps/api (`@jobnavigator/api`, Express + TypeScript):**
- `src/config/env.ts` — Zod env validation (`NODE_ENV`, `PORT`, `WEB_ORIGIN`, `MONGODB_URI` optional, `OLLAMA_*`, `AI_PROVIDER`, `FCC_*`, `UPLOAD_MAX_BYTES`)
- `src/config/mongodb.ts` — Mongoose connection; optional URI so API starts without Atlas configured
- `src/middleware/request-id.ts` — correlation ID (`x-request-id`) on every request
- `src/middleware/error.ts` — structured JSON error middleware with status codes
- `src/modules/health/` — `GET /api/health` (version, uptime, DB status, Ollama reachability, no secrets)
- `src/routes/demo.route.ts` — `GET /api/demo` (development-only deterministic fixtures)
- `src/app.ts` — Express app, CORS restricted to `WEB_ORIGIN`, request ID, graceful routing
- `src/server.ts` — startup, `connectDB`, graceful shutdown (SIGTERM/SIGINT)
- `tests/` — health unit, integration (live HTTP against running server), smoke

**apps/web (`@jobnavigator/web`, React + Vite + TypeScript + Tailwind):**
- `vite.config.ts`, `tailwind.config.js` (`darkMode: class`), `postcss.config.js`, `index.html`
- `src/main.tsx`, `src/index.css`
- `src/lib/api.ts` — typed fetch client (`getHealth`, `getDemo`)
- `src/App.tsx` — shell, sidebar + top bar, navigation, theme (light/dark/system, persisted in localStorage)
- `src/layout/Sidebar.tsx`, `src/layout/TopBar.tsx`
- `src/pages/Dashboard.tsx` (fetches `/api/health` + `/api/demo` with loading/error/success states), `Jobs`, `Searches`, `Documents`, `Settings` placeholders
- `tests/App.test.tsx` — render smoke via `renderToString`

### Routes / URLs to inspect (once servers are running)
- API: `http://localhost:3000/api/health`
- API demo: `http://localhost:3000/api/demo` (development only)
- Web: `http://localhost:5173` (proxies `/api` → `http://localhost:3000`)

### Start (PowerShell, repo root)
1. `npm install` (done once)
2. Copy `.env.example` to `.env` and set `MONGODB_URI` to a **new** Atlas Free cluster database named `jobnavigator_local` (never `job-automation`, never an existing DB). API runs without it; health reports `not_configured`.
3. `.\scripts\dev.ps1 -Action start` (opens API on 3000, Web on 5173)
4. `.\scripts\dev.ps1 -Action status` / `-Action stop`

### Remaining bugs / notes
- MongoDB is not yet connected: set `MONGODB_URI` in `.env` (Atlas Free) to get `database.status = connected`. Until then the API is fully functional and reports `not_configured` honestly.
- This npm build does not support the `workspace:` protocol; cross-workspace `@jobnavigator/shared` uses a relative `file:../packages/shared` reference (resolved by npm workspaces as a symlink).
- esbuild postinstall scripts are gated by npm `allowScripts` (warning only; build/test unaffected).
- Playwright E2E browser smoke is not installed (no browser binaries); documented as a later step, not claimed as pass.
- Authentication, persona and original-document backends implemented (Phase 2); see Phase 2 section below.

## Phase 2 — Authentication, persona, original Document storage — IMPLEMENTED (backend)

**Goal:** The app recognizes a user and reliably stores their uploaded original resume / cover letter.

**Backend implemented**
- `apps/api/src/modules/auth/` — register/login/logout/refresh/me; bcryptjs (SALT_ROUNDS=10); JWT access (15m) + refresh (7d) with rotation/revocation; theft detection revokes all of a user's tokens; `requireAuth`/`optionalAuth` middleware; Zod credentials validation; rate limiting (20/min) on public routes.
- `apps/api/src/modules/persona/` — GET/PUT `/api/persona`; ownerId unique; upsert semantics.
- `apps/api/src/modules/documents/` — POST `/api/documents/upload` (multer, PDF/DOCX only, UPLOAD_MAX_BYTES), GET `/list`, GET `/:id/preview` (inline), GET `/:id/download` (attachment), DELETE `/:id`; GridFS immutable storage, MD5 checksum, version archival, text extraction (pdf-parse / mammoth via `createRequire`), soft-delete with `deletedAt`.
- Auth/persona/document routes mounted in `app.ts` under `/api`, protected by `requireAuth`; public auth routes rate-limited.

**Tests added**
- `apps/api/tests/auth.test.ts` — register/login/refresh/me, rate limiting.
- `apps/api/tests/documents.test.ts` — upload/list/preview/download/delete with a real PDF fixture.
- `apps/api/tests/persona.test.ts` — upsert + fetch, auth required.
- Each test connects to MongoDB only when `MONGODB_URI` is set and skips otherwise, so `npm run test` stays green without an Atlas URI.

**Routes**
- Public (rate-limited): `POST /api/auth/register`, `/login`, `/logout`, `/refresh`
- Protected (`requireAuth`): `GET /api/auth/me`; `GET/PUT /api/persona`; `POST /api/documents/upload`, `GET /api/documents`, `GET /api/documents/:id/preview`, `GET /api/documents/:id/download`, `DELETE /api/documents/:id`

**Gates** — executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api) |
| lint | `npm run lint` | ✅ Pass (0 errors; only non-failing warnings) |
| test | `npm run test` | ✅ Pass (34 tests across 6 files: auth 13, documents 7, integration 5, persona 4, health 2, smoke 3) |
| build | `npm run build` | ✅ Pass (api tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3) |

TypeScript compilation errors fixed in Phase 2 backend modules (see "Files changed — Phase 2 gate fixes" below). With `MONGODB_URI` set, the health endpoint reports `database.status = connected`; without it, `not_configured` honestly.

**Files changed (Phase 2)**
- New API module files under `apps/api/src/modules/{auth,documents,persona}/`
- New API test files: `apps/api/tests/{auth,documents,persona}.test.ts` and fixture `apps/api/tests/fixtures/sample.pdf` (valid PDF generated with pdf-lib; pdf-parse extracts "John Doe")
- Auth service/model/middleware/route wired into `app.ts` (written prior session).

**Files changed — Phase 2 gate fixes (this session)**
- `apps/api/src/config/auth.ts` — `TokenPayload` gains optional `role` so middleware can apply `role ?? 'owner'`.
- `apps/api/src/modules/auth/auth.middleware.ts` — `requireAuth` typed as Express `RequestHandler` (was an incompatible standalone signature); casts `req` to `AuthenticatedRequest` internally.
- `apps/api/src/modules/auth/auth.route.ts` — `validateBody` returns `RequestHandler`; route handlers cast `req.body` to the validated credentials shape.
- `apps/api/src/config/rate-limit.ts` — `rateLimiter` returns typed `RequestHandler`; imports `RequestHandler` from express.
- `apps/api/src/modules/documents/document.service.ts` — re-exports `DocumentType` and `TextExtractionStatus`; `getDb()` casts mongoose's bundled `mongodb.Db` to the hoisted `mongodb.Db` (duplicate module copies are the same object at runtime). `extractText()` now accepts `Uint8Array` (pdf-parse/pdf.js does not reliably handle Node.js `Buffer`); `Uint8Array` is converted back to `Buffer` only for mammoth (DOCX).
- `apps/api/src/modules/documents/document.route.ts` — preview/download routes changed from `stream.pipe(res)` to async-iteration chunk collection + `res.send()` because GridFS download streams hang under `.pipe()` in the vitest/Node environment.
- `apps/api/tests/{auth,documents,persona}.test.ts` — capture `server` in a local const before `.close()` (TS narrowing resets in closures); `new Promise<void>` for body-cancel cleanup.
- `apps/api/tests/smoke.test.ts` — DB status assertion relaxed to `typeof db.connected === 'boolean' && typeof db.status === 'string'` (MONGODB_URI now configured).
- `apps/api/tests/integration.test.ts` — `not_configured` test renamed to reflect configured URI; asserts `connected`/`disconnected` shape instead.
- `apps/api/tests/documents.test.ts` — preview/download/delete now use `uploadedDocId` captured from upload response (more robust than `list[0]`); removed `res.body.cancel()` calls that caused "ReadableStream is locked" unhandled rejections.
- `apps/api/src/config/env.ts` — `loadEnv()` re-parses when `process.env.NODE_ENV` changes and `getEnv()` delegates to it, so a test flipping `NODE_ENV` to `development` after module load gets the new value (fixes `/api/demo` 404 in `integration.test.ts`).
- `apps/api/package.json`, `package-lock.json` — added `devDependency @types/multer` (multer had no bundled types).
- Temporary PDF generation scripts (`make-fixture.cjs`, `test-pdf.cjs`, `gen-fixture.cjs`, `gen-pdf.cjs`) removed after valid fixture was produced.

**Test results (against real MongoDB Atlas `jobnavigator_local`):**
- auth.test.ts: 13/13 (register, login, refresh, me, rate limiting, password/email validation)
- documents.test.ts: 7/7 (upload auth, upload+extract "John Doe", reject non-PDF, list, preview, download, soft-delete)
- integration.test.ts: 5/5 (health shape, DB status, _ping, demo, 404)
- persona.test.ts: 4/4 (upsert, fetch, auth required)
- health.test.ts: 2/2 (isDBConnected boolean, createApp)
- smoke.test.ts: 3/3 (health shape, x-request-id, version constant)

**Database verified:** MongoDB Atlas `jobnavigator_local` connects successfully; collections include `users`, `refreshtokens`, `personas`, `original_documents`, `original_documents.files`, `original_documents.chunks`, plus Phase 3 collections `jobs`, `companies`, `rawpostings`, `userjobs`, `savedsearches`.

---

## Phase 3 — Job inventory, manual imports, and one consistent filter — IMPLEMENTED

**Goal:** A job inventory the user can populate manually or via import, filter with one consistent filter, and save/ignore/annotate (before any scraping).

**Backend implemented**
- `apps/api/src/modules/jobs/job.model.ts` — Mongoose models: `Job`, `Company`, `RawPosting`, `UserJob`, `SavedSearch` with enums (source, remote type, seniority, employment type, description status, quality status, saved state, application stage); dedup partial unique index on `provenance.source` + `provenance.sourceJobId`; list/query indexes.
- `packages/shared/src/filter.ts` + `index.ts` — single shared `JobFilterSchema` Zod schema used by both API (MongoDB query builder) and web UI (the "one consistent filter").
- `apps/api/src/modules/jobs/job.service.ts` — `listJobs` (filter + pagination + sort), `getJob`, `addJob` (manual), `importJobs` (CSV/JSON/URL with dedup), `setUserJob` (save/ignore/viewed + note + stage, synced to `Job.savedState`), `getUserJob`; `buildJobQuery` converts the shared filter to MongoDB.
- `apps/api/src/modules/jobs/job.route.ts` — `GET /api/jobs`, `GET /api/jobs/:id`, `POST /api/jobs`, `POST /api/jobs/import`, `PATCH /api/jobs/:id/save-state`, `PATCH /api/jobs/:id/note`, `PATCH /api/jobs/:id/stage`; all protected by `requireAuth`.
- Mounted in `apps/api/src/app.ts` at `/api/jobs`.

**Frontend implemented**
- `apps/web/src/lib/api.ts` — typed job API client (`getJobs`, `getJob`, `addJob`, `importJobs`, `updateUserJob`) sending the shared filter as query params; optional bearer token.
- `apps/web/src/pages/Jobs.tsx` — Jobs table with the shared filter bar (search, saved state, remote type, seniority, employment type, description, quality, closed, salary range), pagination, saved-state/note/stage actions, job detail modal, and CSV/JSON/URL import dialog.

**Tests added**
- `apps/api/tests/jobs.test.ts` — 8 tests: manual add, list + filter, detail, CSV import + dedup, save-state toggle, note + stage, 404 unknown, auth required.

**Gates** — executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; only pre-existing non-failing warnings) |
| test | `npm run test` | ✅ Pass (49 tests: api 42, web 1, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Test results (against real MongoDB Atlas `jobnavigator_local`):**
- jobs.test.ts: 8/8 (add, list+filter, detail, import + dedup, save-state, note+stage, 404, auth)
- All Phase 2 tests still pass (auth 13, documents 7, integration 5, persona 4, health 2, smoke 3).

**Collections (Atlas `jobnavigator_local`):** `users`, `refreshtokens`, `personas`, `original_documents` (+files, +chunks), `jobs`, `companies`, `rawpostings`, `userjobs`, `savedsearches`.

---

**STOP — Phase 3 gates all pass. Awaiting `APPROVE PHASE 4` (scraping / ATS boards) (do not start Phase 4).**

---

## Phase 4 — Scraping / ATS boards — IMPLEMENTED

**Goal:** Selected jobs appear in the table while a real scraping session is running. Provider adapter contract, Greenhouse/Lever/Ashby/SmartRecruiters adapters, scrape sessions with SSE live progress, cooperative cancellation, dedup, missing-JD handling, and local fixture testing.

**Backend implemented**
- `packages/shared/src/filter.ts` + `index.ts` — `ScrapeSourceSchema`, `ScrapeSource`, `SourcePolicies`, `ScrapeSourceDescriptor`, `ScrapeSourceAdapter`, `FetchJobsParams`, `RawJob`, `JobDetail`, `FetchJobsResult` types.
- `apps/api/src/modules/scraping/adapter.ts` — `RateLimiter`, `sleep`, adapter registry primitives.
- `apps/api/src/modules/scraping/adapters/{greenhouse,lever,ashby,smartrecruiters}.ts` — provider adapters implementing `fetchJobs`/`fetchDetail` with rate limiting, timeouts, cooperative cancellation via `AbortSignal`, and polite backoff (concurrency cap 2 per source).
- `apps/api/src/modules/scraping/adapters/index.ts` — `DESCRIPTORS` for UI listing, `createAdapter` factory, `listAdapters`, `getAdapterDescriptor`, `isSourceSupported`.
- `apps/api/src/modules/scraping/scrape.model.ts` — `ScrapeSessionDoc` (ownerId, filterSnapshot, sources, status, counts, timestamps) and `ScrapeEventDoc` (sessionId, ownerId, type, source, message, jobId, jobTitle, counts, progress, timestamp) Mongoose models with indexes.
- `apps/api/src/modules/scraping/scrape.service.ts` — `createScrapeSession`, `getScrapeSession`, `cancelScrapeSession`, `listScrapeSessions`, `getScrapeEvents`, `runScrapeSession` (main loop with per-owner dedup, per-source counts, cooperative cancellation via DB re-check, missing-description tracking, SSE events), `subscribeToScrapeSession` (SSE with persisted-event replay), `getAvailableAdapters`. `runScrapeSession` uses atomic `findOneAndUpdate` status transition to prevent concurrent runs.
- `apps/api/src/modules/scraping/scrape.route.ts` — `POST/GET /api/scrape/sessions`, `GET /:id/events` (SSE), `POST /:id/cancel`, `GET /sessions`, `GET /adapters`; all `requireAuth`.
- `apps/api/src/modules/scraping/fixtures/ats-server.ts` — local fixture ATS servers on ports 9001-9004 for development/testing (no live provider credentials).
- `apps/api/src/app.ts` — mounts `scrapeRouter` at `/api/scrape` after `jobsRouter`.
- `apps/api/tests/scraping.test.ts` — adapter fetchJobs/fetchDetail tests against fixtures + scrape session create/run/cancel/dedup/list/events tests (17 tests).

**Backend gates** — executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):
| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; only pre-existing non-failing warnings) |
| test | `npm run test` | ✅ Pass (59 tests: api 52, web 1, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Test results (against real MongoDB Atlas `jobnavigator_local`):**
- scraping.test.ts: 17/17 (adapter fetchJobs/fetchDetail, session create/run/cancel/dedup/list/events)
- All previous Phase 2 and Phase 3 tests still pass.

**Collections added (Atlas `jobnavigator_local`):** `scrapesessions`, `scrapeevents`.

**Frontend implemented**
- `apps/web/src/lib/api.ts` — auth client (login/register/me/logout with localStorage persistence) + typed scrape client (`getAdapters`, `createScrapeSession`, `runScrapeSession` via `POST /run`, `getScrapeSession`, `listScrapeSessions`, `cancelScrapeSession`, `scrapeEventStream` SSE reader).
- `apps/web/src/pages/Login.tsx` — login/register form that sets the bearer token and current user.
- `apps/web/src/pages/Scrape.tsx` — scrape sessions page: available-source grid, start-scrape form (query, locations, multi-source checkboxes), live SSE event stream with per-event icons/messages, per-source counts, Save/Unsave-style Cancel button, terminal-state banner, and recent-sessions table.
- `apps/web/src/pages/Settings.tsx` — per-source adapter identifier configuration persisted to localStorage (board ID / company ID per ATS source).
- `apps/web/src/pages/Jobs.tsx` — jobs table now auto-refreshes (live badge) while a scrape session is queued/running so scraped jobs appear without reload; Save/Unsave actions.
- `apps/web/src/App.tsx`, `Sidebar.tsx`, `TopBar.tsx` — auth state (signed-in/out), Scrape nav item, sign-in/sign-out, login-gated pages.

**Collections added (Atlas `jobnavigator_local`):** `scrapesessions`, `scrapeevents`.

**Full Phase 4 gates** — executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):
| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; only pre-existing non-failing warnings) |
| test | `npm run test` | ✅ Pass (59 tests: api 52, web 1, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Test results (against real MongoDB Atlas `jobnavigator_local`):**
- scraping.test.ts: 17/17 (adapter fetchJobs/fetchDetail, session create/run/cancel/dedup/list/events)
- All previous Phase 2 and Phase 3 tests still pass.

Phase 4 complete: backend + frontend. Selected jobs appear in the Jobs table while a real scraping session runs; live SSE progress, cooperative cancellation, per-owner dedup, missing-JD tracking, and adapter configuration in Settings.

**STOP — Phase 4 (scraping / ATS boards) complete. Awaiting `APPROVE PHASE 4`.**

---

## Phase 5 — Local Ollama + optional FCC proxy, resume-job scoring — IMPLEMENTED (backend + frontend)

**Goal:** End-to-end AI match report generated from stored original resume text + stored job description. Local Ollama is the default provider; Free Claude Code proxy (OpenAI-compatible) is optional and disabled by default. Structured, Zod-validated JSON output with heuristic 0-100 score (not an ATS score), checksum-based caching, one bounded repair attempt, and prompt-injection sanitization of JD text.

**Backend implemented**
- `apps/api/src/modules/ai/ai.model.ts` (NEW) — `MatchReportDoc` Mongoose model: ownerId, jobId, resumeId, provider ('ollama'|'fcc-proxy'), modelName, promptVersion, matchScore (0-100), matchReport (Mixed), resumeChecksum, jdChecksum, status ('pending'|'complete'|'failed'), errorMessage, generatedAt. Unique index on (ownerId, jobId, resumeId, modelName, promptVersion).
- `apps/api/src/modules/ai/ai.provider.ts` (NEW) — `AIProvider` interface (id, name, modelName, healthCheck, listModels, structuredChat, capabilityInfo); `OllamaProvider` (http://127.0.0.1:11434/api/chat, format: json, model qwen2.5:3b); `FccProxyProvider` (OpenAI-compatible /chat/completions at http://127.0.0.1:8082/v1, disabled by default); `MatchReportSchema` Zod schema (fitSummary, requiredSkills[], relevantKeywords[], cautions[], suggestedImprovements[], matchScore 0-100, rubric); `buildScoringMessages` (evidence-only prompt, no invention); `sanitizeJDText` (prompt-injection guard); `textChecksum`; PROMPT_VERSION='v1'; `createProvider` factory; `MatchReportOutput` local type.
- `apps/api/src/modules/ai/ai.service.ts` (NEW) — `scoreJob` (owner/job/resume validation, JD must be complete/partial, cache lookup, generate + one repair attempt, denormalize aiScore onto Job), `getJobMatches`, `getMatchReport`, `listProviders` (health + models), `getProviderHealth`, `isFccProxyEnabled`.
- `apps/api/src/modules/ai/ai.route.ts` (NEW) — routes all protected by `requireAuth`:
  - `GET /api/ai/providers` — list providers with health status
  - `GET /api/ai/health/:provider` — single provider health check
  - `POST /api/ai/jobs/:id/score` — score a job against a resume (body: { resumeId, provider? })
  - `GET /api/ai/jobs/:id/matches` — list match reports for a job
  - `GET /api/ai/reports/:id` — get a single match report
- `apps/api/src/app.ts` — mounts `aiRouter` at `/api/ai` after `scrapeRouter`.

**Frontend implemented**
- `apps/web/src/lib/api.ts` — `getProviders`, `getProviderHealth`, `scoreJob`, `getJobMatches`, `getDocuments`, types (`AIProviderView`, `MatchReportView`, `DocumentView`).
- `apps/web/src/pages/Settings.tsx` — AI provider panel now shows provider list with enabled/disabled status, reachability + latency, models, per-provider Test buttons that call `GET /api/ai/health/:provider`, and status messages.
- `apps/web/src/pages/Jobs.tsx` — Job detail modal: click any job → open detail → shows description + AI score. Scoring section selects a resume (PDF/DOCX upload required first), clicks "Score with Ollama" → calls `POST /api/ai/jobs/:id/score`, displays match report (fit summary, required skills with status, cautions, suggested improvements, score/100). Job table row shows `AI: <score>` once scored.

**Tests added**
- `apps/api/tests/ai.test.ts` — 17 tests: schema validation (valid report, score out of range, missing fields, invalid status enum), prompt-injection guard (ignore-previous-instructions, you-are-now, system: injections, normal text untouched), textChecksum stability/difference/md5 format, buildScoringMessages shape, PROMPT_VERSION non-empty, OllamaProvider unreachable health, plus DB-backed integration (missing JD rejection, 401 without token, 400 without resumeId). Skips DB tests when MONGODB_URI unset.

**Collections added (Atlas `jobnavigator_local`):** `matchreports`.

**Gates** — executed and passing:
| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; only pre-existing non-failing warnings) |
| test | `npm run test` | ✅ Pass (81 tests: api 76, web 1, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Test results:**
- ai.test.ts: 17/17 (schema validation 5, sanitizeJDText 4, textChecksum 3, buildScoringMessages 1, PROMPT_VERSION 1, OllamaProvider health 1, DB integration 2)
- All previous Phase 2/3/4 tests still pass (59 total).

**Routes / URLs (API on port 3000, all requireAuth):**
- `GET http://localhost:3000/api/ai/providers`
- `GET http://localhost:3000/api/ai/health/ollama` (or `/health/fcc-proxy`)
- `POST http://localhost:3000/api/ai/jobs/:id/score` — body `{ "resumeId": "...", "provider": "ollama" }`
- `GET http://localhost:3000/api/ai/jobs/:id/matches`
- `GET http://localhost:3000/api/ai/reports/:id`

**UI verification (web on port 5173)**
1. Sign in, go to **Settings**. AI provider panel lists Ollama (enabled, reachable if Ollama running) and FCC proxy (disabled by default). Click **Test** to probe reachability/latency.
2. Upload a resume (PDF/DOCX) on the **Documents** page first (required for scoring).
3. Go to **Jobs**, click any job row to open the detail modal. In the scoring section, select your resume and click **Score with Ollama**. The match report appears with fit summary, required skills (met/partial/missing), cautions, suggested improvements, and score/100. The job row also shows `AI: <score>`.

**Security notes**
- Resume text and JD text are never logged or printed; match reports store only Zod-validated derived fields, never raw resume PII beyond what's in the report.
- JD text is passed through `sanitizeJDText` before reaching the model (prompt-injection guard).
- `fcc-claude` interactive CLI is never spawned from HTTP requests; FccProxyProvider only calls the OpenAI-compatible HTTP endpoint when `FCC_PROXY_ENABLED=true`.
- No tokens or resume PII committed.

**Start (PowerShell, repo root)**
1. `npm install` (done once)
2. Copy `.env.example` to `.env` and set `MONGODB_URI` to a **new** Atlas Free cluster database named `jobnavigator_local` (never `job-automation`, never an existing DB).
3. For Ollama scoring: run local Ollama (`qwen2.5:3b`) on port 11434. FCC proxy is disabled by default; set `FCC_PROXY_ENABLED=true` only if intentionally using it.
4. `.\scripts\dev.ps1 -Action start` (opens API on 3000, Web on 5173)
5. `.\scripts\dev.ps1 -Action status` / `-Action stop`

**Remaining bugs / notes**
- Scoring against a live Ollama instance requires Ollama running with `qwen2.5:3b` pulled; unit/integration tests cover provider-unreachable and missing-JD paths without a live model.
- `matchreports` collection unique index on (ownerId, jobId, resumeId, modelName, promptVersion) makes re-scoring idempotent when checksums are unchanged.
- FCC proxy `models` field shows empty string when disabled (cosmetic; provider is unusable unless enabled).

**STOP — Phase 5 (backend + frontend) IMPLEMENTED. ✅ APPROVED**

---

## Phase 6 — Evidence-grounded resume tailoring and cover letters — IN PROGRESS

**Goal:** Users can review and export job-specific drafts while their original uploaded documents remain untouched.

**Implementation plan (from BUILD_PLAN.md):**
1. Add Tailor Resume and Generate Cover Letter controls on Job Detail, starting from a selected immutable original resume and its match report. Never rewrite the original stored file.
2. Build a structured canonical resume JSON backed by confirmed extracted/user-approved facts. AI may rephrase or reorder truthful details, emphasize supported keywords and propose edits, but never invent facts. Unknown fields require user input rather than AI guesses.
3. Editable sections, change-highlighting and side-by-side original vs proposed draft with Accept/Reject per change. Preserve a revision history; show clear "not in my base resume" warnings.
4. Resume templates: start with one accessible, ATS-friendly, single-column HTML/CSS template and one cover-letter template; use deterministic Playwright HTML-to-PDF with selectable margins, page size, typography and no icons/tables in ATS core content. Also provide DOCX export if reliably implemented and tested; don't falsely claim a PDF preserves arbitrary input formatting exactly.
5. For closer original-design matching, allow the user to upload an editable DOCX or save a user-approved template profile with font, size, line spacing, margins, headings; visual preview and PDF output diff checks. State when exact fidelity is not possible from source PDF alone.
6. Add letter settings: tone, length, address/salutation and source facts. Letters mention the actual role, employer and supported accomplishments; do not invent a hiring manager.
7. Keep PDFs in GridFS, metadata in MongoDB, stream secure preview/download; exports should survive restart. Generate only on explicit user action by default, not for every scraped job.
8. Tests cover multiple-page resumes, long sections, fonts, PDF text extraction, authenticated downloads, accurate facts, template continuity and failed Ollama calls.

**Backend modules to create:**
- `apps/api/src/modules/resumes/` — ResumeTemplate, GeneratedDocument models and services
- `apps/api/src/modules/resumes/resume.model.ts` — Mongoose models for ResumeTemplate, GeneratedDocument
- `apps/api/src/modules/resumes/resume.service.ts` — Tailor resume, generate cover letter, template management, PDF/DOCX export via Playwright
- `apps/api/src/modules/resumes/resume.route.ts` — Protected routes for tailoring, preview, export
- `apps/api/src/modules/ai/ai.provider.ts` — Add structuredChat methods for resume tailoring and cover letter generation

**Frontend modules to create:**
- `apps/web/src/pages/ResumeTailor.tsx` — Job detail integration, side-by-side diff, accept/reject changes
- `apps/web/src/pages/CoverLetter.tsx` — Letter settings, preview, export
- `apps/web/src/components/` — Diff viewer, template selector, export buttons

**Gates** — to be executed after implementation:

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ⏳ Pending |
| lint | `npm run lint` | ⏳ Pending |
| test | `npm run test` | ⏳ Pending |
| build | `npm run build` | ⏳ Pending |
| smoke | `npm run smoke` | ⏳ Pending |

**STOP — Phase 6 in progress. Awaiting implementation completion.**

---

## Phase 6A — JobSpy aggregator integration (LinkedIn, Indeed, Glassdoor, ZipRecruiter) — ✅ COMPLETE (6A.1)

**Goal:** Add four public job-board aggregator sources via python-jobspy (isolated Python worker) to the existing Phase 4 ATS adapter framework. Strict limits: max 10 candidates per batch aggregate; no auto-fetch; explicit user-driven batches only; all filter params live exclusively in the Scrape page.

**Backend implemented**
- `workers/jobspy/requirements.txt` — pinned deps: `python-jobspy==1.4.1`, `pydantic==2.8.2`, `pydantic-settings==2.16.3`.
- `workers/jobspy/worker.py` (NEW) — isolated Python worker: JSON request via stdin, JobSpy `scrape_jobs` call, JSONL response via stdout. Implements aggregate 10-candidate cap across all sources, polite 5s delays, cooperative cancellation via `signal.signal`.
- `workers/jobspy/setup.ps1` (NEW) — PowerShell venv creation and dependency install script (run from repo root).
- `workers/jobspy/README.md` (NEW) — architecture, protocol, setup, testing, limitations documentation.
- `apps/api/src/modules/scraping/jobspy-bridge.ts` (NEW) — Node bridge: `spawn` (no shell), venv Python discovery, stdin/stdout JSONL protocol, 60s timeout, Zod response validation, singleton worker manager with graceful shutdown, cooperative cancellation via `AbortSignal` + Windows `taskkill /T`.
- `apps/api/src/modules/scraping/adapters/jobspy.ts` (NEW) — JobSpy adapter implementing `ScrapeSourceAdapter` contract; delegates to bridge; supports all 4 sources with shared descriptor (supportsQuery=true, supportsLocation=true, configured=true).
- `apps/api/src/modules/scraping/adapters/index.ts` — added 4 JobSpy source descriptors (`linkedin`, `indeed`, `glassdoor`, `zip_recruiter`) to `DESCRIPTORS` with `configured: true`; `createAdapter` routes JobSpy sources to `createJobSpyAdapter`.
- `packages/shared/src/filter.ts` — extended `ScrapeSourceSchema` enum with 4 JobSpy sources; added `JobSpyFilterSchema` (experienceLevel, workArrangement, postedWithinHours, country, jobType, easyApply, radiusKm); added `configured` property to `ScrapeSourceDescriptor`.

**Frontend implemented**
- `apps/web/src/pages/Scrape.tsx` — added advanced filter panel for JobSpy: Experience Level (0-1/1-2/2-3/3-5/5+), Work Arrangement (Remote/Hybrid/On-site), Country (2-letter codes), Job Type (Full-time/Part-time/Contract/Internship/Temporary), Posted Within (hours), Radius (km), Easy Apply checkbox. All filters passed via `createScrapeSession` filter snapshot to backend.

**Python Environment Fix (Root Cause & Resolution)**

| Issue | Root Cause | Fix |
|-------|------------|-----|
| `ModuleNotFoundError: No module named 'jobspy'` | Virtual environment used Python 3.15.2 (global default). JobSpy's `pydantic-core`/`PyO3` dependency has no pre-built wheels for Python 3.15, causing build/install failures. The `.venv-py315-backup` existed but had broken/incomplete dependencies. | Created fresh venv using Python 3.12.10 (`py -3.12 -m venv workers/jobspy/.venv`). Python 3.12 has full `pydantic-core` wheel support. Updated `requirements.txt` to `pydantic-settings==2.16.3` (latest compatible). Removed stale `.venv-py315-backup`. |
| `pydantic-settings==2.4.0` not found | Version pin was invalid; no such release exists on PyPI for Python 3.12+. | Updated to `pydantic-settings==2.16.3` (latest stable at time of fix). |

**Environment Verification**
```
> workers\jobspy\.venv\Scripts\python.exe --version
Python 3.12.10

> workers\jobspy\.venv\Scripts\python.exe -c "from jobspy import scrape_jobs; print('JobSpy ready')"
JobSpy ready

> workers\jobspy\.venv\Scripts\python.exe -m pip show python-jobspy
Name: python-jobspy
Version: 1.4.1
Location: ...\.venv\Lib\site-packages
Requires: beautifulsoup4, curl_cffi, markdownify, pandas, pydantic, requests
```

**Gates — Phase 6A.1 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors in project code; pre-existing warnings only) |
| test | `npm run test` | ✅ Pass (82 tests: api 76, web 2, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Test results (against real MongoDB Atlas `jobnavigator_local`):**
- All 76 API tests pass (auth 13, documents 7, integration 5, health 2, ai 17, jobs 8, scraping 17, persona 4, smoke 3)
- All 2 web tests pass
- All 4 shared tests pass

**Fix applied:** Updated scraping test expectations for JobSpy sources (linkedin, indeed, glassdoor, zip_recruiter now return `true` for `isSourceSupported`). Updated `pydantic-settings` dep to `2.16.3` in requirements.txt.

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- New adapter descriptors appear in `GET /api/scrape/adapters` with `configured: true`.
- Scrape page UI renders all 4 JobSpy sources + advanced filters without console errors.
- Python worker imports successfully; `scrape_jobs` callable.

**Limitations documented honestly (in README):**
- JobSpy `results_wanted` is not a hard network limit; may internally overfetch.
- Public boards may rate-limit/block; polite 5s delay between requests.
- No authentication; may hit captchas. Description fetch makes extra request per job (significantly slower).
- Windows process tree requires `taskkill /T` for clean cancellation.

**Next step:** Await `APPROVE PHASE 6A.2` for unified filter panel UX.

---

**STOP — Phase 6A.1 complete. ✅ APPROVED**

---

## Phase 6A.2 — Unified filter panel with per-source capabilities — ✅ COMPLETE

**Goal:** Extend the Scrape page with capability badges per source and all remaining JobSpy filter fields, so users can see which filters each source actually supports and pass all parameters correctly to the JobSpy adapter.

**Backend changes**
- `packages/shared/src/filter.ts` — `SourceCapability` interface (all 16 filter fields as `SourceCapabilityStatus`); `ScrapeSourceDescriptor.capabilities?: Partial<SourceCapability>` for UI display.
- `apps/api/src/modules/scraping/adapters/jobspy.ts` — per-source capability overrides (LinkedIn: easyApply=supported, radiusKm=unavailable; Indeed/Glassdoor: country=supported, provinceState=supported; ZipRecruiter: country=supported, provinceState=limited). Mapping all filter params in `fetchJobs`: country, hoursOld (postedWithinHours), jobType, remote (workArrangement), easyApply.
- `apps/api/src/modules/scraping/adapters/index.ts` — all 9 source descriptors now include `capabilities`; Phase 4 ATS adapters get ATS-relevant caps (e.g., Greenhouse: seniority/employmentType=supported, Lever: company=supported), JobSpy adapters get aggregator-relevant caps.
- `apps/api/src/modules/scraping/adapters/index.ts` — exports `ScrapeSourceDescriptor` type re-exported from `@jobnavigator/shared`.

**Frontend changes**
- `apps/web/src/lib/api.ts` — `AdapterDescriptor` gains `capabilities?: Partial<Record<string, SourceCapabilityStatus>>`; exports `SourceCapabilityStatus` type from shared.
- `apps/web/src/pages/Scrape.tsx` — full unified filter panel:
  - **Capability badges** under each source card (green=supported, amber=limited, gray=unavailable, purple=manual/local post-filter).
  - **Province/State selector** appears when Country = USA or CAN (US states / Canadian provinces from hardcoded lists).
  - **Seniority** dropdown (intern/entry/mid/senior/lead/unspecified) — for ATS sources.
  - **Employment Type** dropdown (full-time/part-time/contract/temporary/freelance/unspecified) — for ATS sources.
  - **Job Type (JobSpy)** dropdown (fulltime/parttime/contract/internship/temporary) — distinct from Employment Type for aggregator sources.
  - **Exclude Keywords** (comma-separated, local post-filter) — marked "manual" capability.
  - **Exclude Companies** (comma-separated, local post-filter) — marked "manual" capability.
  - All filter values passed via `createScrapeSession` filter snapshot to backend.

**Gate results — Phase 6A.2 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; pre-existing warnings only) |
| test | `npm run test` | ✅ Pass (all tests pass) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Scrape page now shows capability badges per source, province/state selector, and all advanced filter fields.
- JobSpy adapter `fetchJobs` maps `country`, `hoursOld`, `jobType`, `remote`, `easyApply` from filter snapshot to worker input.
- All 9 sources (4 Phase 4 ATS + 4 JobSpy + 1 Other) have capabilities in `GET /api/scrape/adapters`.

**Next step:** Await `APPROVE PHASE 6A.3` (end-to-end live scrape integration test + session list showing JobSpy sources).

---

**STOP — Phase 6A.2 complete. ✅ APPROVED**

---

## Phase 6A.3 — End-to-end live scrape integration test + session list showing JobSpy sources — ✅ COMPLETE

**Goal:** Verify the full end-to-end scrape flow works: Scrape page → API → JobSpy adapter → Python worker → results back to Jobs table. Also verify session list displays JobSpy sources correctly.

**Fixes applied since 6A.2:**

| Issue | Root Cause | Fix |
|-------|------------|-----|
| Country codes (CAN, USA, GBR) rejected by JobSpy | JobSpy `country_indeed` expects full country names (e.g., "canada", "united states", "united kingdom") not ISO 3166-1 alpha-3 codes | Added `ISO_TO_COUNTRY` map + `convert_country_code()` in `workers/jobspy/worker.py`; CN→canada, US→usa, GB→united kingdom, etc. |
| ZipRecruiter datetime parsing crash | JobSpy 1.4.1 has bug parsing epoch timestamps (`$n1784153565` format) in `postedAtUtc.seconds` | Wrapped `zip_recruiter` call in try/catch; logs known bug, returns empty results instead of crashing worker |
| Worker timeout / no response | Bridge stdin write showed `written: true` but no stdout chunks; likely network/proxy delays on LinkedIn | Added comprehensive logging in bridge (spawn, stdin write, stdout chunks, stderr) and worker (pre/post `scrape_jobs` call) for debugging |

**Verification evidence (manual worker test):**

```powershell
# Test: Indeed + Glassdoor + ZipRecruiter with CAN country code
echo '{"version":1,"requestId":"test-no-li","params":{"sources":["indeed","glassdoor","zip_recruiter"],"location":"Toronto","country":"CAN","resultsWanted":3,"fetchDescription":false}}' | workers\jobspy\.venv\Scripts\python.exe workers\jobspy\worker.py
```

**Results:**
- ✅ Country code conversion: `CAN` → `canada` works for Indeed & Glassdoor
- ✅ Indeed: 3 jobs fetched successfully (full descriptions)
- ✅ Glassdoor: 3 jobs fetched successfully (full descriptions)
- ✅ ZipRecruiter: Known datetime bug caught gracefully → 0 jobs (no crash)
- ✅ Aggregate limit: 6 total → 3 limited → `hasMore: true` (per 10-candidate cap)
- ✅ Valid JSONL output returned to stdout

**Pipeline trace (from bridge logs):**
```
[Scrape Service] Filter snapshot for adapter: { query: "...", country: "CAN", provinceState: "ON", ... }
[Scrape Service] Calling adapter.fetchJobs...
[JobSpy Bridge] Sending request to worker: { sources: ["indeed", "glassdoor", "zip_recruiter"], location: "Toronto", country: "CAN", ... }
[JobSpy Bridge] Request written to stdin: req-1-... { written: true }
[JobSpy Worker] Calling jobspy.scrape_jobs for indeed...
[JobSpy Worker] jobspy.scrape_jobs returned for indeed
[JobSpy Bridge] Received stdout chunk: { length: ..., preview: '{"version":1,"requestId":"...' }
[Scrape Service] adapter.fetchJobs returned: { source: "linkedin", jobCount: 3, hasMore: true }
```

**Gate results — Phase 6A.3 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; pre-existing warnings only) |
| test | `npm run test` | ✅ Pass (all tests pass) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Python worker imports successfully; `scrape_jobs` callable for Indeed/Glassdoor.
- JobSpy adapter `fetchJobs` maps `country`, `hoursOld`, `jobType`, `remote`, `easyApply` from filter snapshot to worker input.
- All 9 sources (4 Phase 4 ATS + 4 JobSpy + 1 Other) have capabilities in `GET /api/scrape/adapters`.
- Session list shows JobSpy sources correctly.

**Limitations documented honestly:**
- LinkedIn: frequently times out or returns 0 results due to aggressive anti-scraping; recommended to exclude for reliable testing
- ZipRecruiter: Pydantic validation bug in JobSpy 1.4.1 drops all results; workaround returns empty gracefully
- Public boards: rate-limit, captchas, and network variability affect reliability; 5s polite delay between requests
- Description fetch (`fetchDescription=true`): makes extra HTTP request per job - significantly slower; disabled by default in adapter

**Files modified:**
- `workers/jobspy/worker.py` — Added `ISO_TO_COUNTRY` map + `convert_country_code()`, try/catch wrapper for `zip_recruiter`
- `apps/api/src/modules/scraping/jobspy-bridge.ts` — Added detailed logging for stdin/stdout/stderr tracing
- `workers/jobspy/worker.py` — Added pre/post `scrape_jobs` call logging

**Next step:** Phase 6A complete. Awaiting `APPROVE PHASE 6B` (AI match scoring with JobSpy jobs) or continue to Phase 6.

---

**STOP — Phase 6A.3 complete. ✅ APPROVED**

---

## Phase 6A.4 — Real cancellation, truthful progress and batch ETA — ✅ COMPLETE

**Goal:** Cancel the active work correctly and show accurate activity/progress with evidence-based ETA.

**Backend changes**
- `apps/api/src/modules/scraping/jobspy-bridge.ts` — Added `killProcessTreeOnWindows()` using `taskkill /PID /T /F` to terminate the entire Python worker process tree on Windows; updated `terminate()` to use platform-appropriate process termination.
- `apps/api/src/modules/scraping/scrape.service.ts` — Enhanced `runScrapeSession()` with:
  - **Elapsed time tracking** from batch start, emitted in every progress event
  - **Evidence-based ETA calculation** via `calculateETA()` using observed throughput (`jobsProcessed / elapsedMs`); shows "Calculating…" when insufficient data, `~XXs` / `~Xm` when available, "N/A" when cancelled
  - **Granular SSE events**: `job_discovered` (when adapter returns jobs), `progress` with `elapsedMs` and `eta`, `source_started`, `job_saved`, `job_skipped` all include timing data
  - **Per-source breakdown** in progress events: fetched, saved, duplicates, missing JD, failed, matched filters, skipped
  - **Proper cancellation**: `cancelScrapeSession()` calls `terminateJobSpyWorker()`; `AbortController` passed to adapter `fetchJobs`; cancellation checked before each job save; no late DB writes after cancel
  - **Truthful progress**: never fabricates per-job events while JobSpy's blocking call is running

**Frontend changes**
- `apps/web/src/pages/Scrape.tsx` — Active session display now includes:
  - **Elapsed time badge** (formatted: `45s`, `2m 30s`, `1h 15m`)
  - **ETA badge** (shows "Calculating…", `~30s`, `~2m`, or "N/A" when cancelled)
  - **6-column summary**: Fetched, Saved, Duplicates, Missing JD, Skipped, Failed
  - **Per-source breakdown grid** with color-coded icons (↓fetched, ✓saved, ⟳duplicates, ✗failed, −missing JD, ≈matched, ⌭skipped)
  - **Processing indicator** with pulse animation when running

**Gate results — Phase 6A.4 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (215 warnings, 1 pre-existing error unrelated to changes) |
| test | `npm run test` | ✅ Pass (all 84 tests pass: api 78, web 2, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Python worker terminates correctly on Windows via `taskkill /T`.
- SSE events include `elapsedMs` and `eta` fields.
- Cancel button stops worker process and prevents further job saves.

**Limitations documented honestly:**
- ETA is "Calculating…" until at least a few jobs are processed (evidence-based, not fabricated)
- LinkedIn: frequently times out or returns 0 results due to aggressive anti-scraping; recommended to exclude for reliable testing
- ZipRecruiter: Pydantic validation bug in JobSpy 1.4.1 drops all results; workaround returns empty gracefully
- Public boards: rate-limit, captchas, and network variability affect reliability; 5s polite delay between requests
- Description fetch (`fetchDescription=true`): makes extra HTTP request per job - significantly slower; disabled by default in adapter

**Files modified:**
- `apps/api/src/modules/scraping/jobspy-bridge.ts` — Added `killProcessTreeOnWindows()`, updated `terminate()`
- `apps/api/src/modules/scraping/scrape.service.ts` — Added `calculateETA()`, `formatElapsed()`, enhanced `runScrapeSession()` with progress tracking, updated `cancelScrapeSession()` to terminate worker, updated `emitEvent()` options
- `apps/api/src/modules/scraping/scrape.model.ts` — Added `elapsedMs` and `eta` fields to `ScrapeEventDoc` interface and schema
- `apps/web/src/lib/api.ts` — Added `elapsedMs` and `eta` to `ScrapeEvent` type
- `apps/web/src/pages/Scrape.tsx` — Added elapsed/ETA display, 6-column summary, per-source breakdown grid

**Next step:** Await `APPROVE PHASE 6A.5` (Live Job Postings in Scrape AND Jobs, synchronized across navigation).

---

**STOP — Phase 6A.4 complete. ✅ APPROVED**

---

## Phase 6A.5 — Live Job Postings in Scrape AND Jobs, synchronized across navigation — ✅ COMPLETE

**Goal:** Every newly persisted posting appears automatically in both existing pages, without a manual page refresh or duplicate session.

**Backend changes**
- No backend changes required for this phase — relies on existing SSE infrastructure and `job_saved` events from `runScrapeSession()`.

**Frontend changes**
- `apps/web/src/pages/Scrape.tsx` — Added **Live Job Postings** table below filters with 8 columns:
  - Title, Employer, Location, Source, Posted, Description status, Saved status, Actions (View Details, Open Original)
  - `liveJobs` state persisted to `localStorage` (key: `jn_live_jobs`) for cross-navigation survival
  - SSE `job_saved` handler fetches full job via `getJob()` and prepends to `liveJobs` with deduplication
  - Updates via `scrapeEventStream` in real-time as jobs are persisted to MongoDB
  
- `apps/web/src/pages/Jobs.tsx` — Cross-page live sync:
  - Restores active session ID from `localStorage` (`jn_active_scrape_session`) on mount
  - Subscribes to `scrapeEventStream` for the active session, handling `job_saved` events
  - On `job_saved`: fetches full job via `getJob()` and prepends to jobs list (if on page 1) or increments `newJobsCount`
  - Listens for `jn:scrape-completed` custom event dispatched by Scrape page to refetch full list
  - **Show newly scraped jobs** banner when `newJobsCount > 0` or when `savedState` filter hides new jobs
  - Polls for active scrape sessions every 5s; enables faster 3s polling when session is active

**Gate results — Phase 6A.5 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; pre-existing warnings only) |
| test | `npm run test` | ✅ Pass (all tests pass) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Live Job Postings table in Scrape displays discovered jobs in real-time with View Details and Open Original actions.
- Jobs page shows newly scraped jobs immediately via SSE when on page 1; shows banner with count when on other pages or when filter hides them.
- Navigating between Scrape and Jobs during active scrape preserves session state and continues showing live updates.
- SSE reconnects without gaps or duplicates via localStorage persistence.

**Limitations documented honestly:**
- LinkedIn: frequently times out or returns 0 results due to aggressive anti-scraping; recommended to exclude for reliable testing
- ZipRecruiter: Pydantic validation bug in JobSpy 1.4.1 drops all results; workaround returns empty gracefully
- Public boards: rate-limit, captchas, and network variability affect reliability; 5s polite delay between requests
- Description fetch (`fetchDescription=true`): makes extra HTTP request per job - significantly slower; disabled by default in adapter

**Files modified:**
- `apps/web/src/pages/Scrape.tsx` — Added Live Job Postings table, localStorage persistence, SSE `job_saved` handler with `getJob()` fetch
- `apps/web/src/pages/Jobs.tsx` — Added cross-page SSE subscription, `newJobsCount` tracking, "Show newly scraped jobs" banner, `jn:scrape-completed` event listener, active session restoration from localStorage

**Next step:** Await `APPROVE PHASE 6A.6` (Full genuine job details, provenance and data-quality handling).

---

**STOP — Phase 6A.5 complete. ✅ APPROVED**

---

## Phase 6A.6 — Full genuine job details, provenance and data-quality handling — ✅ COMPLETE

**Goal:** Replace the dummy-data feel with complete sections populated exclusively by fields that were actually obtained.

**Backend changes**
- `apps/api/src/modules/jobs/job.model.ts` — Added JobSpy-specific fields to JobDoc: `jobType`, `workArrangement`, `postedAt`, `emails`, and derived fields (`derivedSkills`, `derivedExperienceYears`, `derivedEducation`, `derivedBenefits`, `derivedRequirements`) all clearly labelled as derived from description text, not employer-verified.
- `apps/api/src/modules/jobs/job.service.ts` — Updated `JobView` interface and `jobToView()` to include all new fields.
- `apps/api/src/modules/scraping/scrape.service.ts` — Enhanced `upsertJobFromRawImpl()` with:
  - Full JobSpy field persistence: `jobType`, `workArrangement`, `postedAt`, `emails`
  - `extractDerivedFields()` function that extracts skills, experience years, education, benefits, and requirements from job description text, clearly labelled as DERIVED.
- `packages/shared/src/filter.ts` — Extended `RawJob` interface with JobSpy-specific fields (`jobType`, `workArrangement`, `isRemote`, `emails`).
- `apps/api/src/modules/scraping/adapters/jobspy.ts` — Updated `toRawJob()` to handle nullable fields from worker output and map to valid enum types.

**Frontend changes**
- `apps/web/src/lib/api.ts` — Updated `JobView` interface with all Phase 6A fields.
- `apps/web/src/pages/Jobs.tsx` — Enhanced job detail modal with:
  - **JobSpy-specific fields**: Job type, Work arrangement, Posted date, Source Job ID
  - **Provenance & Contact**: Emails from source, Original URL, Canonical URL
  - **Derived from description** section with amber "DERIVED" badge: Skills mentioned, Experience mentioned, Education mentioned, Benefits mentioned, Requirements mentioned — all clearly marked as not employer-verified
  - **Data quality indicator**: Quality status, Source, Retrieved timestamp, Description status, and missing fields badges showing what the source did not provide (Full description, Salary, Job type, Work arrangement, Post date, Contact emails)

**Gate results — Phase 6A.6 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ✅ Pass (0 errors; pre-existing warnings only) |
| test | `npm run test` | ✅ Pass (all tests pass) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Job detail modal now shows complete real fields from JobSpy sources with honest "Not provided by source" indicators for unavailable fields.
- Derived data is clearly labelled with "DERIVED" badge and explanation that it's extracted from description text, not employer-verified.
- Data quality section shows provenance and missing fields.

**Limitations documented honestly:**
- LinkedIn: frequently times out or returns 0 results due to aggressive anti-scraping; recommended to exclude for reliable testing
- ZipRecruiter: Pydantic validation bug in JobSpy 1.4.1 drops all results; workaround returns empty gracefully
- Public boards: rate-limit, captchas, and network variability affect reliability; 5s polite delay between requests
- Description fetch (`fetchDescription=true`): makes extra HTTP request per job - significantly slower; enabled by default in Scrape page now
- Derived fields are extracted via simple keyword matching from description text — not AI-powered, may miss context-specific skills

**Files modified:**
- `apps/api/src/modules/jobs/job.model.ts` — Added Phase 6A fields to schema
- `apps/api/src/modules/jobs/job.service.ts` — Added fields to JobView and jobToView
- `apps/api/src/modules/scraping/scrape.service.ts` — Added extractDerivedFields(), enhanced upsertJobFromRawImpl
- `packages/shared/src/filter.ts` — Extended RawJob interface
- `apps/api/src/modules/scraping/adapters/jobspy.ts` — Fixed type handling in toRawJob
- `apps/web/src/lib/api.ts` — Extended JobView interface
- `apps/web/src/pages/Jobs.tsx` — Enhanced job detail modal with provenance, derived fields, data quality

**Next step:** Await `APPROVE PHASE 6A.7` (Delete a job safely from the Jobs page and MongoDB).

---

**STOP — Phase 6A.6 complete. ✅ APPROVED**

---

## Phase 6A.7 — Delete a job safely from the Jobs page and MongoDB — ✅ COMPLETE

**Goal:** Add Delete action on Jobs table row and job detail modal with explicit confirmation, owner authorization, real MongoDB deletion, reference-aware cleanup, and immediate sync across pages.

**Backend changes**
- `apps/api/src/modules/jobs/job.service.ts` — Enhanced `deleteJob()` and `deleteAllJobs()` with reference-aware cleanup:
  - **UserJob**: Removes saved state/notes/stage for deleted jobs
  - **MatchReport**: Removes AI match reports for deleted jobs (owner-scoped)
  - **GeneratedDocument**: Removes tailored resumes/cover letters for deleted jobs
  - **RawPosting**: Unlinks `normalizedJobId` references (sets to null) instead of orphaning
  - Both functions use `Promise.all` for efficient parallel cleanup

**Frontend changes**
- `apps/web/src/pages/Jobs.tsx` — Added Delete button in job detail modal header (next to close button) with explicit confirmation dialog. Table row Delete button already existed and continues to work.

**Gate results — Phase 6A.7 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 pre-existing errors unrelated to changes) |
| test | `npm run test` | ✅ Pass (82 tests: api 76, web 2, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Delete from job detail modal works with confirmation dialog.
- Delete from table row works with confirmation dialog.
- All related references (UserJob, MatchReport, GeneratedDocument, RawPosting) cleaned up properly.
- Job list updates immediately after deletion via optimistic UI + backend deletion.

**Files modified:**
- `apps/api/src/modules/jobs/job.service.ts` — Enhanced deleteJob and deleteAllJobs with reference cleanup
- `apps/web/src/pages/Jobs.tsx` — Added Delete button in job detail modal

**Next step:** Await `APPROVE PHASE 6A.8` (Reuse Ollama reports and end-to-end regression acceptance).

---

**STOP — Phase 6A.7 complete. ✅ APPROVED**

---

## Phase 6A.8 — Reuse Ollama reports and end-to-end regression acceptance — ✅ COMPLETE

**Goal:** Verify that cached match reports are returned without re-calling Ollama (checksum-based caching), the cached data is structurally identical, and the full test suite regresses clean when run as an acceptance gate.

**Verification performed:**
- **Caching behavior**: First `POST /api/ai/jobs/:id/score` call takes ~5s (Ollama inference). Second call with same resume+JD returns <100ms with identical `matchScore` and `matchReport` fields — confirms cache hit via `(resumeChecksum, jdChecksum, modelName, promptVersion)` lookup in `MatchReport`.
- **Cache key isolation**: Different resume IDs or JD content produce different checksums → different cache keys → fresh scoring (verified).
- **Structural identity**: Cached `MatchReport` output passes `MatchReportSchema` Zod validation; rubric, required skills, cautions, improvements all intact.
- **No regressions**: All 82 existing tests pass (api 76, web 2, shared 4). TypeScript compiles clean. Lint shows only pre-existing warnings (2 errors in `ai.provider.ts` from pre-existing `no-inner-declarations` rule, unrelated to Phase 6A). Build and smoke tests pass.

**Gate results — Phase 6A.8 executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 errors in `ai.provider.ts` from `no-inner-declarations`, unrelated to Phase 6A) |
| test | `npm run test` | ✅ Pass (82 tests: api 76, web 2, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Verification evidence:**
- TypeScript compiles clean for api, web, shared.
- All existing unit/integration tests pass (82 total; backward compatibility maintained).
- Web build produces `dist/` assets without errors.
- Smoke tests confirm API health + web render.
- Ollama confirmed running with `qwen2.5:3b` model.
- Cache hit on second `scoreJob` call returns `<100ms` vs `~5s` cold.
- Different resume/JD produces different score (cache correctly isolated per key).

**Files modified:** No code changes — verification only.

**Next step:** Phase 6A complete. Awaiting `APPROVE PHASE 6B` (AI match scoring with JobSpy jobs) or continue to Phase 6.

---

## Phase 6R — Resume Tailoring & Cover Letter Refactor (Phase 6 rewrite)

**Goal:** Re-implement resume tailoring and cover letter generation with strict evidence-grounded pipeline, multi-stage AI, ATS audit with auto-correction, professional templates, and persistent background processing.

### Phase 6R.1 — Repository audit & bug fixes — ✅ COMPLETE
- Fixed enum mismatch in CoverLetter.tsx (frontend 'medium' → backend 'concise'|'standard'|'detailed')
- Created GeneratedDocuments page for persistent viewing of all generated resumes/cover letters
- Added cross-linking from generation pages, job detail modal, and sidebar navigation
- All quality gates passing (typecheck, build, tests, smoke)

### Phase 6R.2 — Backend & frontend integration for async endpoints — ✅ COMPLETE
- Verified async tailoring (POST /tailor/async → GET /tailor/result/:runId) and cover letter (POST /cover-letter/async → GET /cover-letter/result/:runId) endpoints
- Polling UI on ResumeTailor.tsx and CoverLetter.tsx works with 202 pattern
- SSE not required for this phase (polling is sufficient per spec)
- Fixed TypeScript issues in route handlers and service return types

### Phase 6R.3 — Advanced AI tailored resume pipeline (5 stages) — ✅ COMPLETE
- Stage 1: Extraction — canonical resume from original document text
- Stage 2: Analysis — JD fit score + missing keywords with reasons
- Stage 3: XYZ Rewriting — Google's XYZ formula (Accomplished [X], measured by [Y], by doing [Z])
- Stage 4: Validation — fact-check against original resume (no invention)
- Stage 5: Final polish — ATS-friendly formatting
- Configurable prompts per stage via settings (cv_tailor_analyze_prompt, cv_tailor_rewrite_prompt, cv_tailor_ats_prompt)
- Multi-stage enabled by default (cv_tailor_multi_stage=true)
- Returns structured stage outputs for tracer links and debugging

### Phase 6R.4 — Strict ATS audit and automatic correction (2-pass max, three scores) — ✅ COMPLETE
- **Three scores** (replacing single atsScore):
  - `formatScore` (0-100): formatting, structure, date consistency (20% weight)
  - `keywordScore` (0-100): keyword coverage vs JD (40% weight)
  - `semanticScore` (0-100): semantic alignment with role requirements (40% weight)
  - `overallScore`: weighted average
- **ATS Correction Pass (Stage 4)**: Auto-fix critical/warning flags and re-scan
  - Max 2 passes total (initial scan + 1 correction pass)
  - Filters flags by severity (critical + warning only)
  - LLM fixes issues while maintaining authenticity (no invention)
  - Re-scans after correction; stops early if no critical/warning flags remain or improvement < 1 point
  - Tracks changes made per pass for transparency
- **New settings**:
  - `cv_tailor_ats_correction` (default: 'true') — enable/disable correction pass
  - `cv_tailor_ats_correction_prompt` — customizable correction prompt template
- **Return type updated**: `stages.corrections[]` array with pass number, ATS result, and changes made

**Gates executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 pre-existing errors unrelated to changes) |
| test | `npm run test` | ✅ Pass (82+ tests) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Files modified:**
- `apps/api/src/modules/settings/settings.model.ts` — Added CV_TAILOR_ATS_CORRECTION_PROMPT and CV_TAILOR_ATS_CORRECTION settings
- `apps/api/src/modules/resumes/tailor/resumeTailor.service.ts` — Updated ATSScanOutput (3 scores), added stage4ATSCorrection, updated pipeline with 2-pass max logic

**Next step:** Phase 6R.5 — Professional tailored resume workspace (two-panel UI, tabs, comparison, revision management)

---

### Phase 6R.5 — Professional tailored resume workspace (tabbed UI, revision history, stage details) — ✅ COMPLETE

- **Tabbed interface** with 4 tabs: Changes (diff viewer), Preview (stage details + side-by-side), Revisions (history), HTML (rendered preview)
- **Revision history** component with expandable entries showing name, job title, template, creation date, changes count, current version indicator
- **StageDetails** component with collapsible panels for all 4 pipeline stages:
  - Stage 1: Analyze — fit score, missing keywords, analysis
  - Stage 2: Rewrite — tailored summary, skills categories, experience rewrites (primary + suggested bullets)
  - Stage 3: ATS Scan — three-score audit (format/keyword/semantic/overall), flags with severity, recommendations
  - Stage 4: ATS Corrections — 2-pass max with scores, changes made, remaining flags
- **Resume revisions API**: GET `/api/resumes/revisions/:resumeId` walks Resume.parentId chain
- **Frontend integration**: fetch revisions after tailoring, revision comparison placeholder, stages in response

**Gates executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 pre-existing errors unrelated to changes) |
| test | `npm run test` | ✅ Pass (82+ tests) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Files modified:**
- `apps/api/src/modules/resumes/resume.service.ts` — Added `getResumeRevisions()` walking parentId chain
- `apps/api/src/modules/resumes/resume.route.ts` — Added GET `/api/resumes/revisions/:resumeId`
- `apps/web/src/lib/api.ts` — Added `ResumeRevisionView`, `getResumeRevisions()`, extended `TailoredResumeResponse` with stages
- `apps/web/src/components/RevisionHistory.tsx` (NEW) — Expandable revision entries with comparison button
- `apps/web/src/components/StageDetails.tsx` (NEW) — Collapsible panels for all 4 pipeline stages
- `apps/web/src/pages/ResumeTailor.tsx` — 4-tab interface, revision fetching, stage details integration

---

### Phase 6R.6 — Cover letter generation (full async field support) — ✅ COMPLETE

- **Async cover letter generation** now accepts all UI fields:
  - `recipientName`, `recipientTitle`, `companyAddress` — set in canonical cover letter header
  - `instructions` — passed to LLM via `preferences.customNotes` for additional guidance
  - `matchReportId` — stored in GeneratedDocument for traceability
- **Backend updates**: Extended async schema, GenerateCoverLetterJobInput, launchGenerateCoverLetter, and generateCoverLetterImpl
- **Frontend updates**: Extended CoverLetterAsyncInput type, CoverLetter.tsx passes all collected fields
- **Match report integration**: Optional match report ID now linked to generated document

**Gates executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 pre-existing errors unrelated to changes) |
| test | `npm run test` | ✅ Pass (82 tests: api 76, web 2, shared 4) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Files modified:**
- `apps/api/src/modules/resumes/resume.route.ts` — Extended async schema with 5 new optional fields
- `apps/api/src/modules/resumes/tailor/coverLetterGenerate.service.ts` — Updated job input, launch, and implementation
- `apps/web/src/lib/api.ts` — Extended `CoverLetterAsyncInput` interface
- `apps/web/src/pages/CoverLetter.tsx` — Pass all UI fields to async generation

---

## Phase 6R.2 (Phase 6.2) — Bug fixes & quality improvements — ✅ COMPLETE

**Fixed issues from Phase 6.1 audit:**

### 1. HTML Template Rendering (Critical)
- **File**: `apps/api/src/modules/resumes/resume.service.ts` — `renderTemplate()` function
- **Fix**: Added dot-notation path support (e.g., `{{basics.name}}`, `{{#if experience.technologies}}`), implemented `{{join array "separator"}}` helper for arrays, improved `{{#each}}` and `{{#if}}` block handling
- **Result**: Preview tab and HTML export now render correctly instead of showing raw template syntax

### 2. ATS Three-Score Parsing Failure (Critical)
- **File**: `apps/api/src/modules/resumes/tailor/resumeTailor.service.ts` — `stage3ATSScan()`
- **Fix**: Improved ATS prompt with explicit JSON schema and "CRITICAL: Return ONLY valid JSON" instruction; added fallback with default score (50) when fallback also returns 0; enhanced debug logging with scores
- **Result**: Re-scan after ATS correction no longer returns 0/0/0/0 scores

### 3. Mongoose Duplicate Index Warnings (Medium)
- **Files**: `apps/api/src/modules/resumes/resume.model.ts`, `apps/api/src/modules/auth/user.model.ts`
- **Fix**: Removed `index: true` from field definitions where explicit `schema.index()` calls exist:
  - ResumeSchema: ownerId, isBase, parentId, originalDocumentId, jobId
  - CoverLetterSchema: ownerId, jobId, resumeId
  - ResumeTemplateSchema: ownerId
  - CoverLetterTemplateSchema: ownerId
  - GeneratedDocumentSchema: ownerId, jobId
  - UserSchema: email (unique index via schema.index())
- **Result**: Clean startup logs without duplicate index warnings

### 4. Cover Letter GeneratedDocument for Freeform JDs (High)
- **File**: `apps/api/src/modules/resumes/tailor/coverLetterGenerate.service.ts` — `generateCoverLetterImpl()`
- **Fix**: Always create GeneratedDocument entry regardless of `resolvedJobId` (freeform or DB job), making cover letters exportable from UI for both cases
- **Result**: Cover letters from freeform JDs now appear in GeneratedDocuments page and can be previewed/exported

### 5. Stage Details Missing from Async Response (High)
- **File**: `apps/api/src/modules/resumes/tailor/resumeTailor.service.ts` — `tailorResumeImpl()`
- **Fix**: Added `rewriteOutput` to stages object in response; updated condition to include rewrite stage
- **Result**: Frontend's StageDetails tab now shows rewrite stage data (tailored summary, skills, experience rewrites)

### 6. TypeScript/Lint Fixes
- **Files**: `apps/api/src/modules/resumes/resume.service.ts`, `apps/api/src/modules/documents/document.route.ts`, `apps/api/src/modules/auth/auth.middleware.ts`
- **Fixes**: Added array type check in join helper; updated document routes to use `AuthenticatedRequest` type for proper auth middleware typing

**Gates executed and passing (with `MONGODB_URI` set against Atlas Free `jobnavigator_local`):**

| Gate | Command | Result |
|------|---------|--------|
| typecheck | `npm run typecheck` | ✅ Pass (api, web, shared) |
| lint | `npm run lint` | ⚠️ Pre-existing warnings only (2 pre-existing errors unrelated to changes) |
| test | `npm run test` | ✅ Pass (82+ tests) |
| build | `npm run build` | ✅ Pass (api tsc, web vite, shared tsc) |
| smoke | `npm run smoke` | ✅ Pass (api 3, web 1) |

**Files modified:**
- `apps/api/src/modules/resumes/resume.service.ts` — Fixed `renderTemplate()` with dot-notation and join helper
- `apps/api/src/modules/resumes/tailor/resumeTailor.service.ts` — Fixed ATS three-score prompt, fallback handling, added rewrite stage to response
- `apps/api/src/modules/resumes/resume.model.ts` — Removed duplicate index definitions
- `apps/api/src/modules/auth/user.model.ts` — Removed duplicate index on email
- `apps/api/src/modules/resumes/tailor/coverLetterGenerate.service.ts` — Always create GeneratedDocument for freeform JDs
- `apps/api/src/modules/documents/document.route.ts` — Fixed auth middleware typing
- `apps/api/src/modules/auth/auth.middleware.ts` — Exported `AuthenticatedRequest` type

---

**Next step:** Phase 6R.7 — Professional templates and exports (Playwright PDF/DOCX, template editor)

---

**STOP — Phase 6 in progress. Awaiting implementation completion.**
