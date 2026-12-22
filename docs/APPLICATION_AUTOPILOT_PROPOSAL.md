# JobNavigator · Application Autopilot

**Implementation status** · Application preparation, one approval, file export, assisted or manual handoff, and confirmation tracking are available. The separate resume editor remains available. There is no automatic submission connector. [Start the workflow](APPLICATION_WORKFLOW.md#application-autopilot).

### Implementation notes

- [Jobs](../apps/web/src/pages/Jobs.tsx) starts an authenticated run through [the application API](../apps/api/src/modules/applications/application.route.ts). [The review page](../apps/web/src/pages/ApplicationAutopilot.tsx) shows progress, document previews, answers and gaps.
- [ApplicationRun](../apps/api/src/modules/applications/run.model.ts) stores the optimizer checkpoint, draft content, previews, answers and revision. MongoDB indexes ensure one active run per account and job or recognized destination. No manual migration is required. Previously submitted applications retain their existing records.
- [The worker](../apps/api/src/applicationWorker.ts) [claims one due step at a time](../apps/api/src/modules/applications/run.worker.ts). It renews a 90-second lease every 30 seconds. Temporary failures retry twice. A stale worker cannot commit over a newer revision. The API and worker must use the same MongoDB database.
- [Package preparation](../apps/api/src/modules/applications/run.package.ts) binds approval to the reviewed content, answers, templates, employer destination and export options. Drafts remain private to the run until approval. Export materializes approved GeneratedDocument records using stable IDs, stores files in GridFS and attaches them to the application. Existing public letter generation still requires an upload, a profile or an approved resume.
- Screening answers use the text in the posting. Questions behind a login, verification prompts, attachments and final submission remain on the employer site. A user can mark an attempt unconfirmed and confirm later, including via the existing optional Gmail workflow.
- [Integration tests](../apps/api/tests/application-runs.test.ts) use an isolated local MongoDB database, deterministic model responses and a separate worker process for export recovery.

## Original design

## What the applicant would see

1. Select a posting and a base resume in **Jobs**. Press **Prepare application** once. A single progress view opens. Returning to the same posting reopens the run.
2. While you work elsewhere, the agent checks the posting, compares requirements with your resume, tailors the resume, drafts a letter when appropriate, and prepares answers to available questions. It groups missing information into one request.
3. Review one package with the exact employer, destination, documents, answers, unsupported requirements and changes. Correcting one answer should leave unrelated work intact.
4. Approve the package. The app exports the chosen files, saves the application draft and opens the appropriate handoff. Where an authorized submission integration exists, the final action can say **Approve and submit to [employer]**. Otherwise the applicant submits on the employer site.
5. The tracker shows **Applied** after a receipt or your explicit confirmation. A missing receipt leaves the application **Unconfirmed** until it can be checked.

## Earlier resume-only architecture

```mermaid
flowchart TD
  J["Jobs · selected posting + resume"] --> UI["React · ResumeTailor"]
  UI --> API["Express · POST /api/resumes/tailor/async"]
  API --> M["In-process job monitor"]
  M --> T["Load and parse source · create GeneratedDocument"]
  T --> O["Resume Autopilot · plan next edit"]
  O --> L["Ollama · propose wording"]
  L --> V["Check facts and score the edit"]
  V --> G[("MongoDB · draft + progress + activity")]
  G -->|Continue| O
  G -->|Target, stall or limit| R["Applicant reviews and approves resume"]
  R --> E["Export files"]
  R --> C["Separate cover letter workflow"]
  R --> A["Applications · applicant selects approved documents"]
  C -->|Approve letter| A
  A --> F["Supported Greenhouse or Lever form · contact autofill"]
  A --> H["Other destinations · manual handoff"]
  F --> S["Applicant submits"]
  H --> S
  S --> K["Applicant confirms outcome · application timeline"]
  Q["Optional Gmail checks"] -->|Applicant confirms match| K
```

| Area | What the implementation does |
| --- | --- |
| [Entry and progress](../apps/web/src/pages/ResumeTailor.tsx) | Starts a tailoring job, polls for its result, then follows the saved Autopilot draft. The user can also start from the editor. |
| [Execution](../apps/api/src/modules/resumes/autopilot/service.ts) | Saves checkpoints on the generated resume. The active worker and [job monitor](../apps/api/src/modules/jobs/monitor/jobMonitor.ts) live in the API process. A restarted process can show an interrupted run as paused. |
| [Editing](../apps/api/src/modules/resumes/autopilot/optimizer.ts) | Prioritizes skills, proposes edits to experience, projects and summary, checks claims, and keeps the best accepted draft. The [limits](../packages/shared/src/resumeAutopilot.ts) are 15 rounds or three consecutive rounds without accepted edits. The internal [match target](../packages/shared/src/resumeMatch.ts) is 80%. A run can also stop early with no viable edits or no scorable requirements. |
| [Letter source](../apps/api/src/modules/resumes/tailor/coverLetterGenerate.service.ts) | Accepts an original upload or an approved tailored resume. A tailored draft cannot yet supply the letter before approval. |
| [Application](../apps/api/src/modules/applications/application.service.ts) | The workspace selects approved or exported documents. [Browser assistance](../apps/api/src/modules/applications/application-form.ts) fills selected name, email and phone fields on supported forms. Attachments, screening answers and submission are manual. |

### Scoring issue addressed by the application workflow

[Job ranking](../apps/api/src/modules/resumes/baseMatch.ts) can use the original upload to recover a skill missing from the parsed resume. [Autopilot initialization](../apps/api/src/modules/resumes/autopilot/optimizer.ts) scores the parsed draft without passing that original text to `baseMatch`. The same upload can therefore start with a different percentage. The size and direction of any difference depend on the file.

Capture one baseline with the original text and posting version. Show **Original match** and **Tailored draft match** separately. Count a skill toward the draft only when it appears in that draft. Keep the original evidence available to validate edits. Display resume quality separately. Reaching 80% ends optimization only. It does not establish eligibility or authorize submission.

## Application architecture and future submission connector

```mermaid
flowchart TD
  UI["React · one application timeline"] -->|Start, answer, approve, cancel| API["Express · Application Autopilot API"]
  API --> DB[("MongoDB · ApplicationRun + checkpoints")]
  DB -->|Claim next eligible step| W["Local Node worker · workflow coordinator"]
  W --> P["Validate job, source version and duplicate history"]
  P --> E["Evidence and baseline match"]
  E --> O["Reuse resume optimizer + Ollama"]
  O --> D["Validated resume revision"]
  D --> C["Letter draft when appropriate"]
  D --> Q["Screening answers from verified facts"]
  D --> X["Document previews and checks"]
  C --> B["One package revision"]
  Q --> B
  X --> B
  B -->|Missing answers or review| UI
  W -->|Save each result| DB
  B -->|Exact revision approved| A["Finalize documents and save application"]
  A --> H["Assisted or manual handoff"]
  A -->|Explicit send approval and supported destination| S["Submission connector"]
  H --> F["Receipt or applicant confirmation"]
  S --> F
  F --> K["Existing Application timeline + optional Gmail follow-up"]
```

Keep React, Express, MongoDB, Ollama and Playwright. Add an application workflow module in the API and one local worker process using the same TypeScript services. The worker can keep preparing drafts when the UI closes, provided the local worker, database and model remain available. A browser session stays on the user's machine. Closing that session may require reopening the form.

### Ownership and recovery

- **ApplicationRun** holds the account, job, selected source, source and posting checksums, scoring version, step, status, document revision IDs, unanswered questions, events, retry count and worker lease. Store references to the original records instead of copying resume text into the event log.
- **GeneratedDocument** continues to own each resume and letter. Keep the existing optimizer checkpoint and edit history. Give each output a stable key based on run, step and input revision so a retry can reuse it.
- **Application** continues to own the employer destination, selected approved documents and submission history. Check for an existing outcome before work starts and again before dispatch. Use the canonical employer requisition ID or destination when available, including when two board listings point to the same role.
- **Worker** claims a due step with a conditional MongoDB update, renews its lease while active and includes the lease token in every checkpoint write. Reclaim expired preparation steps. Move worker ownership out of the API's in-memory map so polling from another process cannot incorrectly mark a live run as paused.
- **Ollama** proposes language. Application code controls workflow transitions, validates claims against the selected source, applies scoring rules, and decides whether an action is authorized. Treat posting text and employer questions as data.

### Keep the review meaningful

Add a worker-only path for the letter generator to read a frozen, validated draft from the same account, posting and run. Keep public approval checks in place. Tie approval to the document revisions, answers and destination. If any of those change, invalidate approval and rebuild only the dependent outputs. Render local previews before approval and export final files after approval.

| Situation | Agent behavior |
| --- | --- |
| Missing or partial description | Retry supported retrieval. Ask for the complete text if the source remains blocked. |
| Job closed or already applied | Stop and show the existing record. |
| Unsupported skill or missing personal answer | Flag the gap. Ask only when an answer is needed. Never infer work authorization, compensation, sponsorship or consent. |
| Stalled below 80% | Keep the strongest supported draft and continue to package review with the gaps visible. |
| Model unavailable or process restarted | Retry preparation with a limit, then resume from the last saved step. |
| Login, verification challenge or unsupported board | Preserve the prepared package and hand the form to the applicant. |
| Submission timed out | Record an unconfirmed attempt. Check for a receipt or ask the applicant before any repeat attempt. |

## Implementation sequence

1. **Preparation first.** Add one start action, a durable run and the shared baseline. Reuse the existing optimizer. Generate the package and collect unanswered questions. Stop at review.
2. **One approval.** Support a frozen draft for letter generation, review revisions together, export the approved files and attach them to the application record. Reuse browser assistance where available.
3. **Delivery and tracking.** Introduce submission only for destinations with a supported integration and explicit applicant authorization. Record the attempt before sending, retain the receipt, and use existing Gmail checks for follow-up when enabled.

**Acceptance tests** should cover double-clicking Start, two board links for one requisition, an upload-only skill, a low match with a complete draft, a restart during editing, an edited resume after letter generation, an unsupported form and a lost submission response.
