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

## Workflow

1. In **Discover**, select LinkedIn, Indeed, ZipRecruiter, Glassdoor, or Google Jobs. Choose a country, then a province or state and optionally a city. **Open Google Search** runs a general web search. Add a posting from that search in **Jobs**.
2. Leave **Fetch full descriptions** enabled for tailoring. Open a saved job with a missing LinkedIn description and choose **Retry LinkedIn description**. If the board requires sign-in, open the posting yourself and paste its description in **Jobs**.
3. Choose **Tailor resume**. Accept suggestions while watching the live preview, or edit the text in **Edit resume**. **Compare resumes** shows the original and current draft. **Approve resume** saves the reviewed text for PDF, DOCX, and HTML export.
4. In **Create cover letter**, choose the approved resume for this job. The letter uses the selected posting for the hiring company and the resume for past employers.
5. In **Applications**, save the approved document versions, questions, and notes for the job. Mark the draft **Ready for review**. For compatible hosted forms, choose the contact details to fill and review them in the assisted browser before continuing. Enter screening answers, attach files, and submit yourself on the employer form. Record **Applied** after you confirm submission.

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
