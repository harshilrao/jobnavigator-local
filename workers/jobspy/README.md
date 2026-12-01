# Job board search

JobNavigator uses the free, local [JobSpy](https://pypi.org/project/python-jobspy/) worker to find public listings on LinkedIn, Indeed, ZipRecruiter, Glassdoor, and Google Jobs. Search results include the employer's direct job link when the source supplies one. The **Open Google Search** link opens a general web search with your keywords and location.

## Setup

Install Python 3.10 or later. On Windows, run from the repository root in PowerShell.

```powershell
.\workers\jobspy\setup.ps1
```

On macOS or Linux, run from the repository root.

```sh
python3 -m venv workers/jobspy/.venv
workers/jobspy/.venv/bin/python -m pip install -r workers/jobspy/requirements.txt
```

Refresh the search page once setup completes. For a Python environment elsewhere, set `JOBSPY_PYTHON` to the full path to its Python executable before starting the API.

## Search behavior

- The worker makes unauthenticated requests to public search results. A board can return few results, rate-limit requests, or require sign-in. JobNavigator records provider errors in the search activity. The browser search link and employer board feeds remain available.
- Indeed and Glassdoor use your selected country to choose a regional site. ZipRecruiter supports Canada and the United States. Filters vary by source.
- **Fetch full descriptions** makes additional requests on boards that omit descriptions from search results. Clearing it can speed up large searches. Missing descriptions can be added from the posting before tailoring.
- Greenhouse, Lever, Ashby and SmartRecruiters use employer-specific public feeds. Select an employer source and enter its board ID from the employer's careers site.

## Verify the worker

In PowerShell, send a diagnostic request to the worker.

```powershell
'{"version":1,"requestId":"test","params":{"sources":["linkedin"],"query":"software engineer","location":"Toronto, Canada","country":"CAN","resultsWanted":3,"fetchDescription":false}}' |
  & .\workers\jobspy\.venv\Scripts\python.exe .\workers\jobspy\worker.py
```

The API starts an isolated process per board request and reads a single JSON response. Cancelling the search stops its worker.
