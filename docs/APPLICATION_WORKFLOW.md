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

1. Open a posting in **Jobs**, pick a resume or **My profile**, and choose **Prepare application**. Reopen work in **Applications → Application Autopilot**. You can pause preparation, retry a failed step or cancel a package.
2. If the posting is incomplete, supply its full text when prompted. The writer creates an illustrative resume using the posting, your exact role titles and project names. A separate reviewer compares it with your selected source. Open **Illustrative resume and comparison** to inspect the example and decisions. For an older review, choose **Compare with an illustrative resume** to run these steps.
3. If prompted, select skills you have used and confirm the sentence, or choose **Skip suggestions and continue**. The worker prepares a letter from the resulting draft unless the posting asks applicants to omit one. If letter generation keeps failing, you can continue without it. Review **Supported keyword coverage**, **Original match**, **Draft match**, **Resume quality**, changes, previews and the employer link. Use **Adjust resume wording** to revise the summary or restore original wording. Resume changes regenerate the letter. Saving answers alone keeps the documents.
4. Complete any missing answers. The app looks for screening questions in the posting and can suggest contact details and verbatim experience examples. It leaves personal decisions to you. Check the actual form for additional questions.
5. Select PDF or DOCX and whether to include the letter. **Approve and export** saves the package in Applications. The worker checks source and posting changes before attaching files. Replacing a resume keeps earlier files attached until the new package is approved.
6. Download the files and finish on the employer site. Supported Greenhouse and Lever pages offer contact autofill. You attach the files, enter remaining answers and submit. For a missing receipt, choose **I submitted but have no confirmation**. Check your email or the employer account before attempting again. Record **Applied** only after confirmation.

### How the comparison works

The writer and reviewer use separate requests to the configured local Ollama model. The worker assigns a distinct ID to each role, even for repeated titles. The example stays in the private application run. Its hypothetical accomplishments never count toward scores, answers, the letter or exported documents. The reviewer can expand an abbreviation in the same source field or restore a tool explicitly listed in an upload. A focused second pass is available for missed tools in recognized skill lists. After that, you can confirm additional skills yourself.

Coverage counts each distinct required or core keyword group supported in the draft by your base or a confirmed addition. One alternative satisfies its group. Preferred groups and eligibility checks appear separately. **Draft match** weights skills, work, projects and other sections. For example, six of eight supported groups give 75% coverage even if the weighted match exceeds 80%. Seven of eight give 87.5%. You can finish below the target.

The worker checks the posting and selected source again between steps. Changes invalidate the comparison and approval. If the writer is unavailable, new runs can use the earlier optimizer. If the comparison fails, review the retained draft manually or choose **Retry resume comparison**. Existing runs need no migration.

See the [application architecture](APPLICATION_AUTOPILOT_PROPOSAL.md) and [comparison design](RESUME_COMPARISON_PROPOSAL.md) for checkpoints, recovery and integration limits.

### Add skills omitted from the upload

In an open review, choose **Add experience missing from your resume**. Select up to eight terms you have used. **Summary and skills** keeps the statement separate from your employment history. Choose a specific job or project to add a bullet there instead. Each choice also adds new technical skills to the draft.

Choose **Generate sentence**. Notes and resume quotes are optional. The preview can offer a matching example bullet for that specific role, fresh wording or an editable template. It shows projected coverage and weighted match. Edit the sentence as needed and choose **Confirm and add to draft**. The app recalculates the match, refreshes the letter and returns to review. **Undo last addition** removes the most recent group. If you skipped suggestions, use **Choose other skills manually** to revisit them. The base resume and original match remain unchanged.

The 80% target is an internal estimate. The application does not assume which tools you used from a general description of your work. For example, a reference to web services leaves the choice of REST or SOAP to you.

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

Ollama suggests changes to the summary, experience and projects. JobNavigator organizes relevant skills, checks the wording against your starting draft, and scores each proposed replacement. Changes appear in the same tab without asking for proof or individual approvals. The 80% target is JobNavigator’s internal match estimate. Employer scoring can differ.

If Autopilot runs out of direct keyword edits below the target, it asks Ollama to review the remaining wording and the resume watcher's suggestions. It also tries this review after two unsuccessful attempts on the same section. A wording fix can keep the same score if it clears a flagged issue and retains the original details. The log shows which fixes were saved and why other suggestions were skipped. Missing software names in the posting alone cannot establish that you used those tools.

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
- The document pipeline derives concrete skills and role technologies from the uploaded resume. During review the browser keeps a draft of accepted suggestions and edits. The approved canonical snapshot is the source for export and for cover letters based on a reviewed resume. Cover-letter company references are resolved from the saved job and approved experience after generation.
- Assisted autofill uses a separate Chromium window on the computer running the API. It supports compatible hosted Greenhouse and Lever forms and pauses network requests while you review the filled fields. The browser session is temporary and the saved draft remains in Applications. If the form is unsupported or requires verification, use **Open posting** and complete it in your browser. Record the outcome manually.
