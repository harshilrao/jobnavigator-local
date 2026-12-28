# Connected Autopilot

These features use the existing API, worker and MongoDB account. The [JobNavigator reference](https://github.com/vesaias/JobNavigator/tree/2754a8572f6ac991580a1a237645566d1b1bf085) inspired the workflow. The local implementation uses the existing job records, templates, application review screen and plan sign-in.

## Run locally on Windows

Use Node.js 20 or newer, the existing MongoDB configuration and the same Windows user for the API and worker. Keep private values in the ignored root `.env.local`. Check your Git status before committing. Keep your own strong authentication secrets and local services private.

1. In the repository root, install the updated lockfile with `npm.cmd ci`. For PDF export or the browser tests, run `npx.cmd playwright install chromium`.
2. For Free Claude Code (FCC) fallback, start your FCC server and add these settings to the root `.env.local`. Match the base URL to your server. Add `FCC_API_KEY` there only if required by your server.

   ```dotenv
   FCC_PROXY_ENABLED=true
   FCC_BASE_URL=http://127.0.0.1:8082/v1
   ```

3. Run `npm.cmd run dev` to start the API, web app and worker. Restart all three after changing configuration. Sign in to [JobNavigator](http://localhost:5173).
4. In **Settings → ChatGPT plan**, choose **Continue with ChatGPT** and authorize the application if your account offers plan access. Turn on **Use my ChatGPT plan in Autopilot**, **ChatGPT first** and **Five-stage workflow**. Choose Automatic or a model listed for this account. Select **Save ChatGPT settings**. Existing accounts retain their current routing until you change it.
5. In **Settings → AI models**, enable **Free models only** and **Automatic fallback**. Save the assignments. Confirm FCC lists a usable free or local model for each role. A local option is `ollama/qwen3.5:4b` if installed and advertised by FCC. Disable paid fallbacks in FCC Admin too. Model IDs alone cannot guarantee what an external gateway charges.
6. In **Jobs**, choose a base resume and a posting with its full description, then select **Autopilot**. The separate **Prepare application** path uses the existing local workflow. The first parse of an uploaded PDF or DOCX can still use Ollama. A completed profile with skills or work history avoids that parsing step.

### How routing works

| Stage | Result |
| --- | --- |
| Requirements and skills | Extract posting terms, organize supported skills and leave unmatched terms for review. |
| Resume writer | Propose edits to the original summary, experience and projects. |
| Resume reviewer | Compare proposed wording to the original fields and check readability and keyword coverage. |
| Letter writer | Draft a letter using the reviewed resume unless the posting explicitly excludes letters. |
| Letter checker | Review each sentence and remove unsupported claims before presenting the package. |

The first three stages checkpoint in MongoDB. Letter writing and checking are separate model requests in one worker step. An interrupted worker may repeat that step. Check facts and missing skills, edit the package and approve export in JobNavigator. You submit the application yourself.

**ChatGPT first** uses the existing authorized plan connection. It does not require a paid OpenAI API key. With automatic fallback on, a confirmed `subscription_sharing_usage_limit_exceeded` response pauses the plan and routes the interrupted request and subsequent work to FCC models with free or local IDs. A generic 429 or a temporary usage-check failure stays on the plan and can retry. Reconnect for an authorization error. If the gateway has no usable models, correct the assignments and retry from the saved run.

Use **Manage usage** to check your allowance and control extra spending. After a reset, select **Resume plan requests** in Settings. The app does not poll for a reset or infer remaining credits from token counts. With automatic fallback off, the plan limit stops drafting.

## Connect a local MCP client

Open **Settings → Connected tools → MCP server** and create a token. Copy it once into your client’s private credential store. Each account has one active token per connection type. Tokens expire after 30 days and are stored as hashes on the server. Replacing or revoking one invalidates it for subsequent requests.

| Client setting | Value |
| --- | --- |
| Transport | Streamable HTTP, stateless |
| URL | `http://127.0.0.1:3000/api/mcp` |
| Authorization header | `Bearer <MCP token>` |
| Read tools | `list_jobs`, `get_job`, `list_resumes`, `list_documents`, `list_applications`, `list_runs`, `get_run`, `ai_usage` |
| Optional actions | `save_job`, `prepare_application` |

Use a local desktop or CLI client that can send a bearer header without a browser Origin. A hosted client cannot reach this machine’s loopback address. Do not expose the endpoint through a public tunnel. The client should display tool arguments for approval and treat job descriptions as untrusted content.

Start read-only. Ask your client to call `list_jobs` with `{"q":"Developer","limit":5}` or `ai_usage` with `{"days":"7"}`. To allow writes, create a replacement token with the action checkbox selected. A write requires `confirmed: true` in its arguments. This flag is supplied by the client, so grant action access only to trusted clients. Saving a posting takes a reviewed public HTTPS URL, title, optional company and full description. To start a draft, use IDs from the list tools or the special profile ID `persona`.

```json
{"jobId":"<job ID>","resumeId":"persona","confirmed":true}
```

Use the returned run ID with `get_run`. The worker must be running. A draft may send resume and posting text to the configured providers. There is no tool to submit applications.

## Install the Chrome extension

1. Visit `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select the repository’s **extension** folder. No extension build is required.
2. Create a separate **Chrome extension** token in **Settings → Connected tools**. Paste it in the popup. Chrome stores it for the browser session. **Disconnect** clears this browser’s copy. **Revoke** in JobNavigator disables it on the server.
3. On a public HTTPS job page, choose **Save posting**. Check the title, employer, URL and full description before saving. If extraction misses the description, select its text on the page before capturing. Repeated captures of the same destination are deduplicated per account.
4. On the employer application, choose **Preview autofill**. Review, edit or deselect suggestions from your profile and matching saved answers. Choose **Fill selected fields** and verify the result. An employer page can read values immediately after filling.
5. If you enabled AI answers when creating the token, **Draft with AI** offers a separate confirmation for each unmatched text area. The question and career details go to configured providers. Generated answers start unchecked.

The popup targets the active top-level HTTPS page and calls the API at `127.0.0.1:3000`. It skips existing values, hidden or disabled controls, file uploads, checkboxes and recognized sensitive questions such as salary, eligibility and consent. Matching is heuristic. Review every selection. Custom widgets, embedded frames and shadow DOM may need manual entry. Open embedded forms directly if possible. Upload files and submit manually.

## Read the dashboard

**Dashboard → AI usage and cost** shows today or the last 7, 30 or 90 UTC days. Refresh after a run. Calls include retries and failed generation requests. The table groups by provider and model. The recent list shows the last 20 calls. Model discovery, health checks and historical activity before installation are excluded.

The API and worker store request metadata for up to 90 days using a MongoDB TTL index. Usage events omit prompts, answers, credentials and exception messages. Recording is best effort. A database write failure does not invalidate an otherwise valid model result.

A reported USD cost takes precedence for metered providers. Local Ollama inference counts as zero provider cost. For other models, supply optional rates in USD per million tokens as JSON in `.env.local`. This is an illustrative rate table. Replace the model key and rates with your actual provider values.

```dotenv
AI_PRICES_USD='{"openai/example-model":{"input":2,"output":8,"cached":1,"write":2}}'
```

Use the exact provider/model ID. Optional cached-read and cache-write rates default to the input rate. Rates apply to future calls. Missing counts and unknown costs stay marked as unavailable. ChatGPT plan requests stay unpriced. Totals include only priced calls and cannot substitute for a provider bill.

## Verify changes

From the root, run `npm.cmd run typecheck` and `npm.cmd run build`. The following focused tests use mock model responses. Supply a disposable local MongoDB connection to exercise the MCP client and worker tests. Without the loopback test configuration, those integration tests skip.

```powershell
$env:MONGODB_URI = 'mongodb://127.0.0.1:27017'
$env:MONGODB_DB_NAME = 'jobnavigator_test_connected'
npm.cmd run test -w apps/api -- tests/integrations.test.ts tests/astra-autopilot.test.ts tests/fcc-client.test.ts
npm.cmd run test -w apps/web -- tests/UsageDashboard.test.tsx tests/ChatgptPlanSettings.test.tsx
node --test extension/tests/form.test.mjs extension/tests/popup.test.mjs
```

Run these commands in a separate test terminal. Keep the development server on its usual database. The extension tests use Chromium with fixture pages and a simulated extension bridge.
