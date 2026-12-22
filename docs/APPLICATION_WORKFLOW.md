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

Set `OLLAMA_MODEL=qwen2.5:7b` in the API's local `.env`. Use `qwen2.5:3b` on a machine with less memory. Both run locally. Job discovery and the application tracker use no paid AI API. See the [Ollama Qwen model sizes](https://ollama.com/library/qwen2.5) and [JobSpy setup](../workers/jobspy/README.md).

For development and testing with NVIDIA's hosted API, use `DOCUMENT_LLM_PROVIDER=nvidia`, `NVIDIA_API_KEY`, and a catalog model ID in `NVIDIA_MODEL`. The default NVIDIA model is `meta/llama-3.3-70b-instruct`. Confirm prototype access and model availability on your account before sending real resume data. The key stays in the API process. xAI's Grok API has metered rates. [NVIDIA developer access](https://docs.api.nvidia.com/nim/docs/product) · [xAI pricing](https://docs.x.ai/developers/pricing)

## Application Autopilot

Run `npm run dev` from the repository root. This starts the web app, API and local application worker. If you start the API and web app separately, start `npm run worker` in a third terminal. Keep MongoDB and Ollama available. The worker picks up saved runs after a restart.

### FCC Autopilot

In **Jobs**, choose a **Base resume** or **My profile**, then select **Autopilot** on the job row. This opens progress, runs all six agents and opens one review automatically. You can leave the screen and return through **Applications**. Viewing details or changing the ranking resume alone starts no FCC calls. Finish or cancel an active package before switching preparation methods for that posting.

1. Start [Free Claude Code](https://github.com/Alishahryar1/free-claude-code#use-the-api-directly) with `fcc-server` or FCC Desktop. Configure providers and any gateway rate limits in FCC Admin.
2. Add these settings to the ignored repository-root `.env.local` file. For authenticated gateways, put the FCC proxy token in `FCC_API_KEY` there. Keep individual provider keys in FCC.

   ```dotenv
   FCC_PROXY_ENABLED=true
   FCC_BASE_URL=http://127.0.0.1:8082/v1
   ```

3. Restart the API and worker together after changing environment variables. Open **Settings → AI models** and select **Refresh models**. The [shared FCC client](../apps/api/src/modules/ai/fccClient.ts) discovers provider IDs at `GET /v1/models?view=messages` and requests streamed JSON via `POST /v1/chat/completions`.

#### Use your ChatGPT plan in Autopilot

1. Start the app and FCC as above. Keep the browser, API and worker on the same computer and run the API and worker under the same operating system account.
2. In **Settings → ChatGPT plan**, select **Continue with ChatGPT**. Approve the optional plan permission in the OpenAI window. JobNavigator never asks for your ChatGPT password or an OpenAI API key. The authorization page returns to a temporary listener on `127.0.0.1`. It expires after five minutes.
3. Review [ChatGPT usage settings](https://chatgpt.com/settings/usage). Set your app limit and keep additional credit usage off if you want to use only your included allowance. JobNavigator cannot change your credit preferences. [OpenAI explains plan limits and permissions](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites).
4. Choose **Automatic**, a model available to the connected account, or **Free FCC only** for each writing role. Save any changes. Autopilot uses the first visible ChatGPT model when set to Automatic. The separate **Automatic fallback** switch under **AI models** controls whether failed ChatGPT requests can go to free or local FCC models. Review the gateway's own fallback choices separately.
5. Choose a base resume and **Autopilot** in Jobs. **Prepare application** stays local. JobNavigator sends the job and resume content to the chosen providers, including FCC for supporting steps. JobNavigator keeps your upload unchanged.

With the plan enabled, FCC extracts job requirements and groups skills. One request plans and drafts the resume. Local scoring and the ATS agent supply suggestions for a single hiring manager review that also edits for a consistent voice. The cover letter uses a third writing request when appropriate. FCC runs the separate letter check. Retries and regeneration can use additional requests. If a plan limit is reached, use **Manage usage** and then **Resume plan requests** in Settings.

In the review, inspect **Resume comparison**, open **Why declined?** for skipped edits, and use the **Changes** tab to compare wording. **Regenerate a section** updates just the selected section and refreshes the letter. The app uses your configured default resume template. **ATS Standard** provides single-column formatting. Check for inaccurate claims before approval, especially new skills and responsibilities. Download PDF or DOCX and submit on the employer site yourself.

**Account storage.** The API and worker use [OpenAI's local app flow](https://developers.openai.com/siwc/token-sharing-open-source) and store separate credentials under `~/.jobnavigator/chatgpt`, protected by Windows DPAPI or owner-only Unix permissions. **Disconnect** clears local tokens, attempts remote revocation and retains the registration for reconnection. If remote revocation fails, disconnect the app in ChatGPT settings as well.

#### Choose models for your account

**Free models only** is on by default for accounts without saved assignments. Previously saved assignments retain their routing until you change them. Turning the switch on clears incompatible picks to **Automatic**. Click **Save changes** to apply your choices. The worker reads them at the start of each FCC step. A request already in progress keeps its original selection.

Free mode allows local Ollama models and explicitly free variants from supported routers. It filters both primary and backup models, including environment overrides. If no eligible route remains, the step stops. FCC advertises model IDs, not your account balance. Check provider limits and keep FCC Admin’s separate **Fallback Models** list empty or restricted to free models.

The automatic free routes prefer GLM Flash for JD analysis, local Qwen for skills, DeepSeek Flash for ATS and review, and Mistral Medium for humanizing. The resume writer prefers OpenRouter Z.ai GLM 5.3 Free. The cover letter writer prefers OpenRouter INTELLECT-4 Free. With automatic fallback on, each can try the other model, followed by NaraRoute GLM 5.3 Flash Free and ZenMux GLM 4.7 Flash Free. The shared free backups start with OpenRouter Recursive Flint 1.1 Free and then local Qwen models. Unavailable routes are skipped. **Use suggested free models** selects the first available preference per agent and leaves backups automatic. Keeping all rows on **Automatic** lets the primary adapt when a model disappears.

With the free filter off, **Use suggested models** fills six roles with available matches and leaves the Skills Agent unchanged. This mode can incur provider charges.

- **Automatic** follows the server preferences below. A selected primary overrides those preferences. A selected fallback limits failover to that one model. **Automatic fallback** off keeps JobNavigator on the primary. FCC can still apply its own routing rules.
- **Max review attempts** defaults to two and accepts one through five. The reviewer counts each request, including corrections and fallback calls, separately for the resume and letter. A successful review ends the attempts. A failed review still requires attention.
- **Restore defaults** then **Save changes** clears your overrides. If a provider is offline, you can clear saved choices and change the review limit. New selections must be available in FCC.

#### Server preferences with the free filter off

| Agent | Preferred routes, in order | Environment override |
| --- | --- | --- |
| JD analyzer | Gemini Flash Lite, Cerebras GPT-OSS, Groq GPT-OSS | `FCC_MODEL_ANALYZE` |
| Keyword extraction within JD analysis | Groq Llama, Groq GPT-OSS 20B or 120B, Ollama Qwen | `FCC_MODEL_KEYWORDS` |
| Resume writer | NVIDIA Nemotron, TokenRouter Kimi, Groq Qwen | `FCC_MODEL_WRITE` |
| ATS optimizer | ZenMux DeepSeek, Groq GPT-OSS | `FCC_MODEL_OPTIMIZE` |
| Humanizer | NaraRoute Kimi, TokenRouter Kimi, Groq Qwen, NVIDIA Nemotron | `FCC_MODEL_HUMANIZE` |
| Resume and letter reviewer | OrcaRouter DeepSeek, Cerebras GPT-OSS, Groq GPT-OSS | `FCC_MODEL_VERIFY` |
| Cover letter writer | TokenRouter Kimi, NVIDIA Nemotron, xKiro Qwen, Groq Qwen | `FCC_MODEL_LETTER` |

The Skills Agent uses the posting, the current resume and model suggestions to build **Skills in this draft**. It can add skills absent from the upload. Both match scores use the same posting terms discovered during this run, so they can differ from the initial estimate in Jobs. Your source resume stays unchanged.

Enter an exact discovered model ID for any override. A task override takes precedence over `FCC_MODEL`, which replaces the built-in task preferences. The client then tries advertised entries from `FCC_FALLBACK_MODELS`, a comma-separated list. Its default order is OpenRouter Free, Kilo Auto Free, Groq GPT-OSS 120B, then Ollama Qwen 2.5 3B and Qwen 3.5 4B. Set it to an empty value to disable that extra list. FCC can also perform its own provider fallback. The progress screen shows the successful route requested by JobNavigator.

**Privacy and checks.** FCC can forward job text, resume content and generated drafts to external providers. Check provider privacy and billing settings before using a real resume. New uploads are parsed by local Ollama. Use **Prepare application** in job details for local preparation. The resume reviewer checks wording, repetition and job relevance. JobNavigator does not verify generated resume claims against your upload. Check skills, duties and achievements yourself before approval. Cover letters have a separate sentence review. Approval exports the files and opens the application workspace. Submission stays on the employer site.

**Accepted** and **declined** count proposed resume edits. JobNavigator keeps the current text when a suggestion repeats an existing line, loses a keyword, lowers the score or fails a wording or format check. **Reverted** counts earlier changes undone by the reviewer. A failed cover letter leaves the completed resume available.

Each stage saves its result in MongoDB. Temporary failures retry twice. A rate-limited model cools down before reuse. After fixing a configuration or model issue, choose **Retry** to resume the saved step. Use **Continue without letter** if letter preparation fails and you only need the resume.

### Local preparation

1. Open a posting in **Jobs**, pick a resume or **My profile**, and choose **Prepare application**. Reopen work in **Applications → Application Autopilot**. You can pause preparation, retry a failed step or cancel a package.
2. If the posting is incomplete, supply its full text when prompted. The writer drafts an example for the role. A separate reviewer proposes wording and skills for your draft. Open **Illustrative resume and comparison** to inspect the example and decisions.
3. The worker prepares a letter unless the posting asks applicants to omit one. If letter generation fails, you can continue without it. Review **Draft keyword coverage**, **Original match**, **Draft match** and the document previews. Under **Edit skills, summary and bullets**, uncheck unwanted skills, correct the summary and edit or clear individual bullets. Select **Update resume** to refresh the preview and letter. Removing a skill from the skills list leaves mentions elsewhere in the resume, so check the other sections too.
4. Complete any missing answers. The app looks for screening questions in the posting and can suggest contact details and verbatim experience examples. It leaves personal decisions to you. Check the actual form for additional questions.
5. Select PDF or DOCX and whether to include the letter. **Approve and export** saves the package in Applications. The worker checks source and posting changes before attaching files. Replacing a resume keeps earlier files attached until the new package is approved.
6. Download the files and finish on the employer site. Supported Greenhouse and Lever pages offer contact autofill. You attach the files, enter remaining answers and submit. For a missing receipt, choose **I submitted but have no confirmation**. Check your email or the employer account before attempting again. Record **Applied** only after confirmation.

### How the comparison works

The writer and reviewer use separate requests to the configured local Ollama model. Each role has its own ID, even for repeated titles. The example stays in the application run. The reviewer can apply relevant wording and skills directly to the draft without pausing for individual confirmation. Check the resulting draft for accuracy.

**Draft keyword coverage** counts required and core keyword groups mentioned in the current draft. One alternative satisfies its group. Preferred groups and eligibility checks appear separately. **Draft match** weights skills, work, projects and other sections. A high score does not verify experience. You can finish below the target.

The worker checks the posting and selected source again between steps. Changes invalidate the comparison and approval. If the writer is unavailable, new runs can use the earlier optimizer. If the comparison fails, review the retained draft manually or choose **Retry resume comparison**. Existing runs need no migration.

See the [application architecture](APPLICATION_AUTOPILOT_PROPOSAL.md) and [comparison design](RESUME_COMPARISON_PROPOSAL.md) for checkpoints, recovery and integration limits.

### Add more keywords during review

In **Add job keywords to a section**, select up to eight terms. Choose **Summary and skills** or a specific job or project for a new bullet.

Choose **Generate sentence**. Notes are optional. Edit the proposed sentence and choose **Add to draft**. The app recalculates the match, refreshes the letter and returns to review. **Undo last addition** removes the most recent group. The base resume and original match stay unchanged.

## Individual document workflow

1. In **Discover**, select LinkedIn, Indeed, ZipRecruiter, Glassdoor, or Google Jobs. Choose a country, then a province or state and optionally a city. **Open Google Search** runs a general web search. Add a posting from that search in **Jobs**.
2. Leave **Fetch full descriptions** enabled for tailoring. Open a saved job with a missing LinkedIn description and choose **Retry LinkedIn description**. If the board requires sign-in, open the posting yourself and paste its description in **Jobs**.
3. Choose **Tailor resume**. Accept suggestions while watching the live preview, or edit the text in **Edit resume**. **Compare resumes** shows the original and current draft. **Approve resume** saves the reviewed text for PDF, DOCX, and HTML export.
4. In **Create cover letter**, choose the approved resume for this job. The letter uses the selected posting for the hiring company and the resume for past employers.
5. In **Applications**, save the approved document versions, questions, and notes for the job. Mark the draft **Ready for review**. For compatible hosted forms, choose the contact details to fill and review them in the assisted browser before continuing. Enter screening answers, attach files, and submit yourself on the employer form. Record **Applied** after you confirm submission.

## Find jobs that match your base resume

In **Discover** or **Jobs**, choose a **Base resume**. JobNavigator starts with the newest fully extracted upload, or your profile if you have no ready uploads. It remembers your selection for this account in this browser. **Tailor resume** opens with the same source.

**Best ATS match first** ranks the full result set before pagination. Jobs scoring at least 80% appear first, with the newest posting first for equal scores. **80%+ only** hides lower and unscored postings without deleting them. **Newest first** turns off scoring. Discover shows new postings saved in the current session. Jobs includes previous sessions and manually added postings.

The percentage uses the same calculation as Autopilot before editing. Ollama reads a new upload once and JobNavigator reuses that extraction. Scoring each job needs no model call. Closed jobs, incomplete descriptions and postings without scorable requirements show **Unscored**. Leave **Fetch full descriptions** on, or add missing descriptions in Jobs. This is a JobNavigator estimate and can differ from an employer's assessment.

## Resume Autopilot

Open **Jobs → Tailor resume**, choose an uploaded resume or a completed profile, and select **Start Autopilot**. You can also start from a draft in the editor. Apply any pending bullet edits first. Autopilot uses the draft shown in the preview.

Ollama suggests changes to the summary, experience and projects. JobNavigator adds relevant skills from the posting, checks readability and scores each proposed replacement. Changes appear in the same tab without asking for proof or individual approvals. The 80% target is JobNavigator’s internal match estimate. Employer scoring can differ.

If Autopilot runs out of direct keyword edits below the target, it asks Ollama to review the remaining wording and the resume watcher's suggestions. It also tries this review after two unsuccessful attempts on the same section. A wording fix can keep the same score if it clears a flagged issue and keeps the draft’s keyword coverage. The log shows which fixes were saved and why other suggestions were skipped. Review suggested tools and wording before approval.

The run stops at the target, when it has exhausted available edits and reviews, after three consecutive rounds without improvement, or after 15 rounds. Use **Pause** and **Resume Autopilot** to suspend and continue, or **Stop Autopilot** to keep the best saved draft and edit it yourself. **Restore best version** replaces subsequent manual edits with the saved result.

**Activity log** shows the latest events first. Choose **Show all** to see which terms Ollama worked on, each accepted or skipped change, score changes and the stopping reason. The resume watcher can still flag issues after editing stops. Choose **Auto detect errors** to see those details. **Download log** saves a chronological text file with UTC timestamps. Each new run replaces the previous log, so download it before rerunning if you want to compare runs. After approval, find the saved log under **Tailored documents → Expand**.

Keep the API, database and Ollama running. You can close Chrome and return through **Tailored documents → Open Autopilot**. After an API restart, resume from the saved draft. Autopilot uses the configured Ollama model for resume tailoring, or `OLLAMA_MODEL` if the normal document provider is different. It never submits an application. Check the final facts and formatting, then choose **Review & finish → Approve resume** to enable downloads.

## Gmail reply checks

1. In Google Cloud, enable the Gmail API and create an OAuth **Web application** client. Register `http://localhost:3000/api/applications/gmail/callback` as an authorized redirect URI, using the API port if yours differs. Add your Gmail address as an OAuth test user if the consent screen is in Testing.
2. In the repo-root `.env`, set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_TOKEN_KEY`. Generate the token key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep it stable so the API can decrypt the stored OAuth refresh token. Restart the local API after changing these settings.
3. Create a Gmail label named **Job Applications** and label your employer replies. The optional `GMAIL_APPLICATION_LABEL` setting overrides the label name. Open the app at `http://localhost:5173` and choose **Applications → Gmail application updates → Connect Gmail**, then **Check now**.
4. Review the suggested status and application match. Confirm to update the timeline with a link to the Gmail thread. An unclear or unmatched reply stays available for review. The manual check reads up to 25 labeled messages from the past 30 days.
5. After verifying a manual check, optionally turn on **Check every 15 minutes**. Checks run while the local API is running. Pending suggestions appear in Applications and survive a restart. An overdue check runs after the API starts again.

Google grants read-only mailbox access and the app limits its message queries to the named label. OAuth tokens are stored encrypted in MongoDB. The reply queue stores the suggested outcome, job match, date, and source link. Subjects and message excerpts are processed during the check. To allow classification of ambiguous snippets with your local installed Ollama model, set `GMAIL_OLLAMA_MODEL`. Leave it unset for rules-based classification. A Google OAuth client in external Testing may require reconnection after seven days. [Google OAuth web-app setup](https://developers.google.com/identity/protocols/oauth2/web-server) · [Gmail scope reference](https://developers.google.com/workspace/gmail/api/auth/scopes)

## Architecture

```text
Discover filters → scrape session → local JobSpy search → listing metadata
                                                           ↓
                                  LinkedIn public detail → saved job and description status
                                                           ↓
                            Compare + edit ← source resume and draft → approved snapshot
                                                                              ↓
                               Application timeline ← posting URL      PDF, DOCX, cover letter
```

- The React form sends the chosen location to the API as a source-native search string. It uses an offline GeoNames snapshot of the United States, Canada and India, including provinces, states and territories and the populated places in the cities15000 dataset. The free dataset is attributed to [GeoNames](https://www.geonames.org/) and used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source files were [cities15000.zip](https://download.geonames.org/export/dump/cities15000.zip) and [admin1CodesASCII.txt](https://download.geonames.org/export/dump/admin1CodesASCII.txt).
- The API owns authenticated scrape sessions, deduplication and progress. It starts the local Python worker for searches and saved-posting retries. For LinkedIn, the worker checks each public listing for a `JobPosting` description or visible job-description markup. It uses the numeric job identifier on LinkedIn's public host and spaces detail requests. A `429` pauses both LinkedIn searches and description retries for the period in `Retry-After`, or five minutes when LinkedIn supplies no time. Saved postings display the retry time and can accept a pasted description during the cooldown. An existing complete description takes priority over a retry.
- A missing, blocked or closed description stays explicit in the saved record. The paste fallback also updates description-derived requirements and skills. Both paths feed the same tailoring and ATS workflow.
- The resume draft can include suggestions from the posting and AI models alongside the uploaded resume’s skills and technologies. During review the browser keeps a draft of accepted suggestions and edits. The approved canonical snapshot is the source for export and for cover letters based on a reviewed resume. Cover-letter company references are resolved from the saved job and approved experience after generation.
- Assisted autofill uses a separate Chromium window on the computer running the API. It supports compatible hosted Greenhouse and Lever forms and pauses network requests while you review the filled fields. The browser session is temporary and the saved draft remains in Applications. If the form is unsupported or requires verification, use **Open posting** and complete it in your browser. Record the outcome manually.
