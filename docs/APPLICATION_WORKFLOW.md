# Job discovery and applications

## Start locally

From the repository root on Windows, with MongoDB and Ollama running and [Python 3.10 or later installed](../workers/jobspy/README.md#setup):

```powershell
npm ci
.\workers\jobspy\setup.ps1
npx playwright install chromium
ollama pull qwen2.5:7b
npm run dev
```

Set `OLLAMA_MODEL=qwen2.5:7b` in the API's local `.env`. Use `qwen2.5:3b` on a machine with less memory. Both run locally. Job discovery, form filling, and the application tracker use no paid AI API. See the [Ollama Qwen model sizes](https://ollama.com/library/qwen2.5) and [JobSpy setup](../workers/jobspy/README.md).

For development and testing with NVIDIA's hosted API, use `DOCUMENT_LLM_PROVIDER=nvidia`, `NVIDIA_API_KEY`, and a catalog model ID in `NVIDIA_MODEL`. The default NVIDIA model is `meta/llama-3.3-70b-instruct`. Confirm prototype access and model availability on your account before sending real resume data. The key stays in the API process. xAI's Grok API has metered rates. [NVIDIA developer access](https://docs.api.nvidia.com/nim/docs/product) · [xAI pricing](https://docs.x.ai/developers/pricing)

## Workflow

1. Search in **Discover**. LinkedIn, Indeed, ZipRecruiter, Glassdoor, and Google Jobs use the local JobSpy worker. **Open Google Search** opens the general web query. Use **Jobs → Add a posting from a link** to save a result from that search. If a provider omits the description, paste it into the saved job before tailoring.
2. Open a result in **Jobs** and choose **Tailor resume**. The ATS review shows supported job terms present in the draft, supported terms still missing, and terms that need evidence. Review the wording before approval.
3. On a supported posting, select **Send this application after I approve the resume** for automatic submission. Alternatively, approve the resume and open **Applications** to select a specific approved cover letter. The workflow can generate one when a supported form requires it.
4. Follow preparation, submission and receipt in **Applications**. Update assessment, interview, offer, accepted, rejected or withdrawn as the employer responds. External board statuses are recorded from your updates.

| Posting destination | Discovery | Submission |
| --- | --- | --- |
| LinkedIn, Indeed, ZipRecruiter, Glassdoor | Public listings through JobSpy, subject to source availability | Supported direct employer form when included, otherwise open the board posting |
| Google Jobs | Public job results through JobSpy | Follow the employer destination |
| General Google Search | Open the browser search | Follow the employer destination |
| Public Greenhouse or Lever job form | Public employer feed or direct URL from a listing | Automatic on recognized forms with available applicant details and explicit approval |

A form that requires login, verification, additional information or unsupported controls is marked **Needs attention**. Add exact screening answers under **Application profile and screening answers**, or complete the posting in your browser. If the submit action ran and receipt is uncertain, verify the application's status on the employer site or in your inbox. JobNavigator holds automatic retries for that posting.

The official board integrations require employer or approved partner access. [LinkedIn Apply Connect](https://learn.microsoft.com/en-us/linkedin/talent/apply-connect) · [Indeed Apply](https://docs.indeed.com/indeed-apply/ats) · [ZipRecruiter partner platform](https://www.ziprecruiter.com/partner/documentation/)

## Architecture

```text
Discover → saved posting with employer URL → tailor → approved resume
                                               ↓
                    Applications API → persistent MongoDB queue
                                               ↓
                    Employer form ← local worker + profile + PDFs
                                               ↓
                       receipt or handoff → application timeline
```

The provider boundary is `apps/api/src/modules/applications/hostedApplication.ts`. URL matching in `applicationTargets.ts` identifies recognized employer forms, and the worker pins each attempt to that posting. The persistent queue deduplicates equivalent employer URLs per user. The worker records its submission boundary before clicking Submit. A worker interruption before this boundary allows a safe retry. An interruption after the boundary requires receipt verification.

Use an authorized adapter for any future native board integration. Candidate-facing status synchronization needs an authorized portal or inbox source and a stable application ID or other reliable association. The current timeline accepts applicant-recorded employer updates. Playwright fixture tests use synthetic applicant details and intercepted employer URLs.

For future parallel development, use a separate Git worktree per area. For example, assign discovery and provider fixtures to `fcc-codex`, document quality and keyword tests to `fcc-claude`, and browser workflow verification to `fcc-pi`. Those tools are optional development assistants. The API runtime runs the packaged local worker and model provider.
