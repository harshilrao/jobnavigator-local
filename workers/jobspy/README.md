# Job board search

JobNavigator uses the free, local [JobSpy](https://pypi.org/project/python-jobspy/) worker to find public listings on LinkedIn, Indeed, ZipRecruiter, Glassdoor, and Google Jobs. Search results include the employer's direct job link when the source supplies one. The **Open Google Search** link opens a general web search with your keywords and location.

## Setup

Install Python 3.10 or later. If Windows reports that Python was not found or opens the Microsoft Store, install Python 3.12 in PowerShell.

```powershell
winget install --exact --id Python.Python.3.12
```

Open a new PowerShell window, return to the repository root, and run setup. The script checks the Windows Python launcher and PATH for a working interpreter.

```powershell
.\workers\jobspy\setup.ps1
```

For an installation outside PATH and the launcher, creating a virtual environment accepts an explicit executable path with `-PythonPath "C:\path\to\python.exe"`. If WinGet is unavailable, use the [Python for Windows installer](https://www.python.org/downloads/windows/).

On macOS or Linux, run from the repository root.

```sh
python3 -m venv workers/jobspy/.venv
workers/jobspy/.venv/bin/python -m pip install -r workers/jobspy/requirements.txt
```

Refresh the search page once setup completes. For a Python environment elsewhere, set `JOBSPY_PYTHON` to the full path to its Python executable before starting the API.

## Search behavior

- The worker makes unauthenticated requests to public search results. A board can return few results, rate-limit requests, or require sign-in. JobNavigator records provider errors in the search activity. The general Google search link remains available.
- Indeed and Glassdoor use your selected country to choose a regional site. ZipRecruiter supports Canada and the United States. Filters vary by source.
- **Fetch full descriptions** makes additional requests on boards that omit descriptions from search results. Clearing it can speed up large searches. Missing descriptions can be added from the posting before tailoring.
- The worker converts description HTML into text with line breaks and bullets. It marks obvious previews and descriptions cut off at 50,000 characters as partial. A complete status cannot guarantee that a board supplied every section.
- Indeed searches prefer the employer name on the listing, with the company profile as a fallback. An explicit work location in the posting takes precedence over general references to hybrid or remote work.
- When a search finds an existing scraped job, it keeps the job ID and saved state. It can restore formatting to a single paragraph when the wording matches, refresh extracted fields and fill missing descriptions. Descriptions you pasted are preserved. Repeat results appear in the session and count as duplicates.
- For LinkedIn the worker reads public detail pages for structured job descriptions or visible description text. A `429` stops the detail batch and starts a shared cooldown for LinkedIn searches and detail requests. The app uses LinkedIn's `Retry-After` when provided, or five minutes otherwise. In Jobs, use **Open LinkedIn posting** to copy the description and paste it while the app waits.

## Verify the worker

In PowerShell, send a diagnostic request to the worker.

```powershell
'{"version":1,"requestId":"test","params":{"sources":["linkedin"],"query":"software engineer","location":"Toronto, Canada","country":"CAN","resultsWanted":3,"fetchDescription":false}}' |
  & .\workers\jobspy\.venv\Scripts\python.exe .\workers\jobspy\worker.py
```

The API starts an isolated process per board request and reads a single JSON response. Cancelling the search stops its worker.
