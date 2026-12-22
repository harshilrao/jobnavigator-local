# Troubleshooting — JobNavigator Local

## Phase 0 known issues and fixes

### MongoDB not installed

**Symptom:** `mongod`, `mongo`, `mongosh` not found; port 27017 not listening.

**Fix options (user choice):**
1. Install MongoDB Community Edition locally (Windows MSI), start `mongod` with `dbpath` pointing to a local data directory, then verify `mongodb://127.0.0.1:27017/jobnavigator_local` connects.
2. Create a MongoDB Atlas Free cluster, set `MONGODB_URI` in `.env` to the Atlas connection string, and never use an existing database implicitly.

Do not assume a cloud provider; decide before Phase 1.

### Node.js v26 vs planned v24 LTS

**Symptom:** Build plan targets Node 24 LTS; machine has v26.13.0.

**Fix:** v26 should be compatible with the planned stack. If a package fails in Phase 1, record the exact error here and consider `nvm` or downgrading only with user permission.

### Port 8082 in use (401 Unauthorized)

**Symptom:** `Get-NetTCPConnection` shows port 8082 listening; `Invoke-RestMethod http://127.0.0.1:8082/v1/models` returns 401.

**Fix** · Check the existing FCC server. If proxy authentication is enabled, set `FCC_API_KEY` to its proxy token in the ignored root `.env.local` file and restart the API and worker. See [FCC Autopilot](APPLICATION_WORKFLOW.md#fcc-autopilot) for model discovery and routing. Keep `FCC_PROXY_ENABLED=false` for local-only preparation.

### FCC returns HTTP 400 while drafting

FCC reached the completion endpoint, but the request was rejected. JobNavigator shows the model ID and a short reason when available. With **Automatic fallback** enabled, the worker moves to the next eligible model for that step. A rejected model gets no further attempts in the same request. Review attempts still count toward the configured limit.

If the run stops, open **Settings → AI models**. Keep **Free models only** and **Automatic fallback** enabled. Set the affected agent's primary and fallback to **Automatic**, or choose two available free models from different providers. Save changes, then open the failed run in **Applications** and select **Retry**. A failure at the Resume Writer step keeps your completed job analysis and skill groups.

### FCC returns HTTP 402 during Autopilot

The provider declined the request for billing or credit reasons. A model can appear in the FCC catalog even if the key cannot use it. With **Automatic fallback** on, JobNavigator tries the next configured model within the remaining review limit. It skips the declined model for the rest of that request.

If the step stopped, open **Settings → AI models**, pick a primary and a fallback from different providers for that agent, then **Save changes**. Return to the failed application and click **Retry** to continue from its last checkpoint. Check billing for the project associated with the affected provider key if you want to keep using that model.

### Ollama on port 11434 already running

**Symptom:** Port 11434 occupied by Ollama PID 21612.

**Fix:** Do not run `ollama serve` again. Use the existing instance. Confirm `qwen2.5:3b` is listed via `ollama list` before Phase 5.
