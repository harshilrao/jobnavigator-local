#!/usr/bin/env python3
"""Read JobSpy requests and write one JSON response per input line."""

from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
import json
import math
import re
import sys
from time import monotonic, sleep
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup, Comment
from jobspy import SCRAPER_MAPPING, Site, scrape_jobs
from jobspy.indeed import Indeed
from jobspy.indeed.constant import hybrid_key
import requests

SOURCES = {"linkedin", "indeed", "glassdoor", "zip_recruiter", "google"}
COUNTRIES = {"USA": "usa", "CAN": "canada", "IND": "india"}
PERIODS = {"hourly": "hour", "monthly": "month", "yearly": "year"}
JOB_TYPES = {"fulltime", "parttime", "contract", "internship", "temporary"}
LINKEDIN_COOLDOWN_SECONDS = 300
LINKEDIN_DETAIL_BUDGET_SECONDS = 35


def text(value):
    return value.strip() if isinstance(value, str) else ""


class ListingIndeed(Indeed):
    """Keep posting-specific fields before JobSpy flattens its search results."""

    def _process_job(self, raw):
        post = super()._process_job(raw)
        # The employer profile may describe a parent company or use an older name.
        post.company = text(raw.get("sourceEmployerName")) or post.company
        if any(attribute.get("key") == hybrid_key for attribute in raw.get("attributes", [])):
            post.work_from_home_type = "hybrid"
        return post


# JobSpy 1.5 runs each registered board in this isolated worker process.
SCRAPER_MAPPING[Site.INDEED] = ListingIndeed


def description_text(value):
    """Keep block boundaries and list items as text, without exposing board HTML."""
    value = text(value)
    if not re.search(r"</?[a-z][^>]*>", value, re.I):
        return value
    soup = BeautifulSoup(value, "html.parser")
    for hidden in soup.select("script, style, noscript, template"):
        hidden.decompose()
    # Source-code indentation isn't a paragraph break. Preserve inline emphasis.
    for node in soup.find_all(string=True):
        if isinstance(node, Comment):
            node.extract()
        else:
            node.replace_with(re.sub(r"\s+", " ", node))
    for tag in soup.find_all(["p", "div", "section", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "br"]):
        tag.insert_before("\n")
        if tag.name == "li":
            tag.insert_before("• ")
        tag.insert_after("\n")
    lines = re.sub(r"(?m)^[ \t]*•\s*(?:•\s*)?", "• ", soup.get_text()).splitlines()
    return "\n".join(line.strip() for line in lines if line.strip() and line.strip() != "•")


def description_status(description):
    if not description:
        return "missing"
    if len(description) > 50_000 or re.search(
        r"(?:\.{3}|…|\b(?:show more|read more|see more|view full (?:job )?description))\s*$",
        description, re.I,
    ):
        return "partial"
    return "complete"


def public_url(value):
    try:
        url = text(value)
        parts = urlsplit(url)
        if parts.scheme in ("http", "https") and parts.hostname and not parts.username and not parts.password:
            return url
    except ValueError:
        pass
    return None


def amount(value):
    return value if isinstance(value, (float, int)) and math.isfinite(value) else None


def linkedin_job_id(value):
    url = public_url(value)
    if not url:
        return None
    parts = urlsplit(url)
    if parts.scheme != "https" or not re.fullmatch(r"(?:(?:www|[a-z]{2})\.)?linkedin\.com", parts.netloc.lower()):
        return None
    match = re.fullmatch(r"/jobs/view/(?:[^/]+-)?([0-9]+?)/?", parts.path)
    return match[1] if match else None


def linkedin_description(html):
    soup = BeautifulSoup(html, "html.parser")
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.get_text())
        except (TypeError, ValueError):
            continue
        pending = list(data) if isinstance(data, list) else [data]
        while pending:
            item = pending.pop()
            if not isinstance(item, dict):
                continue
            graph = item.get("@graph")
            if isinstance(graph, list):
                pending.extend(graph)
            kind = item.get("@type")
            if kind == "JobPosting" or (isinstance(kind, list) and "JobPosting" in kind):
                description = description_text(item.get("description"))
                if description:
                    return description
    content = soup.select_one(".show-more-less-html__markup, [itemprop=description]")
    return description_text(str(content)) if content else ""


def retry_after_seconds(value):
    if not value:
        return LINKEDIN_COOLDOWN_SECONDS
    if value.isascii() and value.isdigit() and len(value) <= 10:
        return max(1, int(value))
    try:
        retry_at = parsedate_to_datetime(value)
        if retry_at.tzinfo is None:
            retry_at = retry_at.replace(tzinfo=timezone.utc)
        return max(1, math.ceil((retry_at - datetime.now(timezone.utc)).total_seconds()))
    except (ValueError, TypeError, OverflowError):
        return LINKEDIN_COOLDOWN_SECONDS


def fetch_linkedin_description(job_id):
    missing = {"description": "", "descriptionStatus": "missing"}
    blocked = {**missing, "descriptionStatus": "blocked"}
    if not job_id:
        return missing
    url = f"https://www.linkedin.com/jobs/view/{job_id}/"
    try:
        for _ in range(3):
            with requests.get(url, timeout=(4, 5), allow_redirects=False, stream=True) as response:
                if response.status_code == 429:
                    return {**blocked, "retryAfterSeconds": retry_after_seconds(response.headers.get("Retry-After"))}
                if response.status_code in (401, 403, 999):
                    return blocked
                if response.is_redirect:
                    destination = urljoin(url, response.headers["Location"])
                    if linkedin_job_id(destination) == job_id and destination != url:
                        url = destination
                        continue
                    if re.search(r"/login|/authwall|/checkpoint|/uas/", urlsplit(destination).path):
                        return blocked
                    return missing
                if response.status_code == 410:
                    return {**missing, "descriptionStatus": "closed"}
                if response.status_code != 200:
                    return missing
                page = bytearray()
                for chunk in response.iter_content(chunk_size=32_768):
                    page.extend(chunk)
                    if len(page) > 2_000_000:
                        return missing
                description = linkedin_description(page.decode("utf-8", errors="replace"))
                return {"description": description[:50_000], "descriptionStatus": description_status(description)}
    except requests.RequestException:
        pass
    return missing


def enrich_linkedin_jobs(jobs):
    deadline = monotonic() + LINKEDIN_DETAIL_BUDGET_SECONDS
    next_request_at = 0
    for index, job in enumerate(jobs):
        if job["description"]:
            continue
        now = monotonic()
        start_at = max(now, next_request_at)
        if start_at >= deadline:
            break
        if start_at > now:
            sleep(start_at - now)
        detail = fetch_linkedin_description(linkedin_job_id(job["url"]))
        next_request_at = monotonic() + 1
        job["description"] = detail["description"]
        job["descriptionStatus"] = detail["descriptionStatus"]
        retry_after = detail.get("retryAfterSeconds")
        if retry_after is not None:
            for remaining in jobs[index + 1:]:
                if not remaining["description"]:
                    remaining["descriptionStatus"] = "blocked"
            return retry_after
        if detail["descriptionStatus"] == "blocked":
            break
    return None


def normalize_job(job, source):
    url = public_url(job.get("job_url"))
    title = text(job.get("title"))
    if not url or not title:
        return None

    description = description_text(job.get("description"))
    posted_at = job.get("date_posted")
    posted_at = posted_at.isoformat() if isinstance(posted_at, (date, datetime)) and str(posted_at) != "NaT" else None
    job_types = [part.strip() for part in text(job.get("job_type")).split(",")]
    job_type = next((part for part in job_types if part in JOB_TYPES), None)

    minimum = amount(job.get("min_amount"))
    maximum = amount(job.get("max_amount"))
    period = PERIODS.get(text(job.get("interval")))
    currency = text(job.get("currency"))
    salary = None
    if currency and period and (minimum is not None or maximum is not None):
        salary = {"currency": currency, "period": period}
        if minimum is not None:
            salary["min"] = minimum
        if maximum is not None:
            salary["max"] = maximum

    emails = [email.strip() for email in text(job.get("emails")).split(",") if email.strip()]
    remote = job.get("is_remote")
    return {
        "sourceJobId": text(job.get("id")) or f"{source}:{sha256(url.encode()).hexdigest()[:24]}",
        "title": title,
        "company": text(job.get("company")),
        "location": text(job.get("location")),
        "url": url,
        "directJobUrl": public_url(job.get("job_url_direct")),
        "description": description[:50_000],
        "descriptionStatus": description_status(description),
        "salary": salary,
        "postedAt": posted_at,
        "source": source,
        "jobType": job_type,
        "isRemote": remote if isinstance(remote, bool) else None,
        "workArrangement": "hybrid" if text(job.get("work_from_home_type")) == "hybrid" else None,
        "emails": emails or None,
    }


def scrape_source(source, params, limit):
    country = params.get("country")
    if source == "zip_recruiter" and country not in (None, "USA", "CAN"):
        raise ValueError("ZipRecruiter supports United States and Canada searches.")

    query = text(params.get("query"))
    location = text(params.get("location"))
    if not query and not location:
        raise ValueError("Enter a job title, keyword, or location.")

    args = {
        "site_name": source,
        "search_term": query or "job",
        "location": location or None,
        "results_wanted": limit if source == "linkedin" else limit + 1,
        "offset": params.get("offset", 0),
        "job_type": params.get("jobType"),
        "hours_old": params.get("hoursOld"),
        "fetch_description": source != "linkedin" and params.get("fetchDescription", True),
        "description_format": "html",
        "verbose": 0,
    }
    if source in ("indeed", "glassdoor"):
        args["country_indeed"] = COUNTRIES.get(country, "usa")
    if source in ("indeed", "glassdoor", "zip_recruiter") and params.get("radiusKm"):
        args["distance"] = max(1, round(params["radiusKm"] / 1.609344))
    if source in ("linkedin", "indeed", "zip_recruiter", "google"):
        args["is_remote"] = params.get("remote") is True
    if source in ("linkedin", "indeed", "zip_recruiter") and params.get("easyApply"):
        args["easy_apply"] = True

    frame = scrape_jobs(**{key: value for key, value in args.items() if value is not None})
    rows = frame.to_dict(orient="records")
    # A full LinkedIn batch may have more results. Leave the next page to a
    # user-requested batch instead of making another request just to check.
    has_more = len(rows) >= limit if source == "linkedin" else len(rows) == limit + 1
    jobs = [normalized for job in rows[:limit] if (normalized := normalize_job(job, source))]
    error = text(frame.attrs.get("errors", {}).get(source))
    warning = " ".join(frame.attrs.get("warnings", {}).get(source, []))
    retry_after = None
    if source == "linkedin":
        if re.search(r"status code 429\b", error) or re.search(r"status code 429\b", warning):
            retry_after = LINKEDIN_COOLDOWN_SECONDS
            for job in jobs:
                if not job["description"]:
                    job["descriptionStatus"] = "blocked"
        elif params.get("fetchDescription", True):
            retry_after = enrich_linkedin_jobs(jobs)
        if retry_after is not None:
            has_more = False
    return jobs, has_more, error, warning, retry_after


def process_request(line):
    response = {"version": 1, "requestId": "unknown", "jobs": [], "hasMore": False, "error": None}
    try:
        request = json.loads(line)
        response["requestId"] = request.get("requestId", "unknown")
        if request.get("version") != 1:
            raise ValueError("Unsupported worker protocol version.")
        params = request["params"]
        if "linkedinUrl" in params:
            job_id = linkedin_job_id(params["linkedinUrl"])
            if not job_id:
                raise ValueError("A public LinkedIn job URL is required.")
            detail = fetch_linkedin_description(job_id)
            retry_after = detail.pop("retryAfterSeconds", None)
            if retry_after is not None:
                response["linkedinRetryAfterSeconds"] = retry_after
            return {**response, "detail": detail}
        sources = params.get("sources")
        if not isinstance(sources, list) or not sources or any(source not in SOURCES for source in sources):
            raise ValueError("Choose one or more supported job boards.")
        limit = params.get("resultsWanted", 10)
        errors = []
        for source in dict.fromkeys(sources):
            try:
                jobs, has_more, error, warning, retry_after = scrape_source(source, params, limit)
                response["jobs"].extend(jobs)
                response["hasMore"] |= has_more
                if retry_after is not None:
                    response["linkedinRetryAfterSeconds"] = retry_after
                if error:
                    errors.append(f"{source}: {error.replace(' (blocked: use a proxy)', '')[:300]}")
                if warning:
                    response.setdefault("warnings", []).append(
                        f"{source}: {warning.replace(' (blocked: use a proxy)', '')[:300]}"
                    )
            except Exception as error:
                errors.append(f"{source}: {str(error)[:300]}")

        if errors:
            if response["jobs"]:
                response.setdefault("warnings", []).extend(errors)
            else:
                response["error"] = "; ".join(errors)
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        response["error"] = f"Invalid worker request: {error}"
    return response


if __name__ == "__main__":
    for line in sys.stdin:
        if line.strip():
            print(json.dumps(process_request(line), allow_nan=False), flush=True)
