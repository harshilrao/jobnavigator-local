from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import json
import unittest
from unittest.mock import MagicMock, patch

from worker import (
    description_text, fetch_linkedin_description, hybrid_key, linkedin_description, linkedin_job_id,
    normalize_job, process_request, retry_after_seconds, scrape_source,
)


class PostingTest(unittest.TestCase):
    @patch("jobspy.indeed.create_session")
    def test_indeed_preserves_the_posting_name_and_structured_description(self, session):
        # Exercise the installed JobSpy parser and DataFrame conversion, without network requests.
        raw = {
            "key": "example", "title": "Salesforce Developer", "dateOnIndeed": 1700000000000,
            "sourceEmployerName": "Example Inc.", "employer": {"name": "Example Group"},
            "location": {"city": "Toronto", "admin1Code": "ON", "countryCode": "CA"},
            "attributes": [{"key": hybrid_key}], "recruit": {"viewJobUrl": None},
            "compensation": {"baseSalary": None, "currencyCode": None, "estimated": None},
            "description": {"html": """
                <p><strong>What you bring</strong></p>
                <ul><li><p>3+ years of <b>Salesforce</b> development</p></li>
                <li>Strong Apex, LWC &amp; SOQL skills</li></ul>
                <p>Work Location: Remote</p>
            """},
        }
        response = session.return_value.post.return_value
        response.status_code = 200
        response.json.return_value = {"data": {"jobSearch": {
            "results": [{"job": raw}, {"job": {**raw, "key": "other", "sourceEmployerName": None}}],
            "pageInfo": {"nextCursor": None},
        }}}
        jobs, _, error, _, _ = scrape_source("indeed", {"query": "salesforce", "country": "CAN"}, 2)
        self.assertFalse(error)
        self.assertEqual([job["company"] for job in jobs], ["Example Inc.", "Example Group"])
        self.assertEqual(jobs[0]["description"],
                         "What you bring\n• 3+ years of Salesforce development\n"
                         "• Strong Apex, LWC & SOQL skills\nWork Location: Remote")
        self.assertEqual(jobs[0]["descriptionStatus"], "complete")
        self.assertEqual(jobs[0]["workArrangement"], "hybrid")

    def test_description_preserves_plain_text_and_excludes_hidden_markup(self):
        self.assertEqual(description_text("Skills: SQL\nPay: $100"), "Skills: SQL\nPay: $100")
        self.assertEqual(description_text(
            "<div>Build <b>Apex</b> classes<br>Design <i>Flows</i>.</div>"
            "<style>ignore</style><!-- hidden --><script>ignore()</script>"),
            "Build Apex classes\nDesign Flows.")

    def test_marks_missing_and_truncated_descriptions(self):
        for value, status in [("<div></div>", "missing"), ("Develop apps…", "partial"),
                              ("Full details... Show more", "partial"), ("a" * 50001, "partial"),
                              ("Develop apps.", "complete")]:
            job = normalize_job({"job_url": "https://example.org/job", "title": "Developer",
                                 "description": value}, "indeed")
            self.assertEqual(job["descriptionStatus"], status)
            self.assertLessEqual(len(job["description"]), 50000)


class LinkedInDescriptionTest(unittest.TestCase):
    def test_parses_structured_and_visible_descriptions(self):
        structured = {"@graph": [{"@type": "JobPosting", "description": "<p>Build dashboards.</p><ul><li>TypeScript</li></ul>"}]}
        html = f'<script type="application/ld+json">{json.dumps(structured)}</script>'
        self.assertEqual(linkedin_description(html), "Build dashboards.\n• TypeScript")
        self.assertEqual(linkedin_description('<div class="show-more-less-html__markup"><p>Maintain pipelines.</p></div>'), "Maintain pipelines.")
        self.assertEqual(linkedin_description("<h1>Sign in to view jobs</h1>"), "")

    def test_accepts_only_linkedin_job_urls(self):
        self.assertEqual(linkedin_job_id("https://ca.linkedin.com/jobs/view/software-developer-123/?trk=board"), "123")
        self.assertIsNone(linkedin_job_id("https://linkedin.com.example.org/jobs/view/123"))
        self.assertIsNone(linkedin_job_id("https://www.linkedin.com/company/example/jobs"))
        self.assertIsNone(linkedin_job_id("https://user@www.linkedin.com/jobs/view/123"))

    @patch("worker.fetch_linkedin_description", return_value={"description": "Develop pipelines.", "descriptionStatus": "complete"})
    @patch("worker.scrape_jobs")
    def test_enriches_each_requested_linkedin_description(self, listing, detail):
        listing.return_value.to_dict.return_value = [
            {"title": "Engineer", "job_url": "https://www.linkedin.com/jobs/view/123/"},
        ]
        listing.return_value.attrs = {}
        jobs, _, _, _, _ = scrape_source("linkedin", {"query": "engineer"}, 10)
        self.assertFalse(listing.call_args.kwargs["fetch_description"])
        detail.assert_called_once_with("123")
        self.assertEqual(jobs[0]["description"], "Develop pipelines.")
        self.assertEqual(jobs[0]["descriptionStatus"], "complete")

        detail.reset_mock()
        jobs, _, _, _, _ = scrape_source("linkedin", {"query": "engineer", "fetchDescription": False}, 10)
        detail.assert_not_called()
        self.assertEqual(jobs[0]["descriptionStatus"], "missing")

    @patch("worker.fetch_linkedin_description", return_value={"description": "", "descriptionStatus": "blocked"})
    def test_single_detail_response_reports_access_status(self, detail):
        result = process_request(json.dumps({
            "version": 1, "requestId": "test",
            "params": {"linkedinUrl": "https://www.linkedin.com/jobs/view/123"},
        }))
        detail.assert_called_once_with("123")
        self.assertEqual(result["detail"], {"description": "", "descriptionStatus": "blocked"})

    @patch("worker.requests.get")
    def test_follows_only_a_canonical_redirect_for_the_same_posting(self, request):
        redirect = MagicMock(status_code=301, is_redirect=True)
        redirect.__enter__.return_value = redirect
        canonical = "https://ca.linkedin.com/jobs/view/developer-123"
        redirect.headers = {"Location": canonical}
        posting = MagicMock(status_code=200, is_redirect=False)
        posting.__enter__.return_value = posting
        posting.iter_content.return_value = [b'<div class="show-more-less-html__markup">Build reports.</div>']
        request.side_effect = [redirect, posting]
        self.assertEqual(fetch_linkedin_description("123"), {"description": "Build reports.", "descriptionStatus": "complete"})
        self.assertEqual(request.call_args.args[0], canonical)

        request.reset_mock()
        redirect.headers = {"Location": "https://www.linkedin.com/jobs/view/999"}
        request.side_effect = [redirect]
        self.assertEqual(fetch_linkedin_description("123"), {"description": "", "descriptionStatus": "missing"})
        request.assert_called_once()

    def test_retry_after_accepts_seconds_and_an_http_date(self):
        self.assertEqual(retry_after_seconds("600"), 600)
        self.assertEqual(retry_after_seconds(None), 300)
        header = format_datetime(datetime.now(timezone.utc) + timedelta(minutes=15), usegmt=True)
        self.assertIn(retry_after_seconds(header), range(898, 901))

    @patch("worker.requests.get")
    @patch("worker.scrape_jobs")
    def test_rate_limit_stops_detail_requests_and_keeps_the_listings(self, listing, request):
        listing.return_value.to_dict.return_value = [
            {"title": "Engineer", "job_url": f"https://www.linkedin.com/jobs/view/{job_id}/"}
            for job_id in (1, 2, 3)
        ]
        listing.return_value.attrs = {}
        throttled = MagicMock(status_code=429, headers={"Retry-After": "180"})
        throttled.__enter__.return_value = throttled
        request.return_value = throttled
        result = process_request(json.dumps({
            "version": 1, "requestId": "test",
            "params": {"sources": ["linkedin"], "query": "engineer"},
        }))
        request.assert_called_once()
        self.assertEqual(result["linkedinRetryAfterSeconds"], 180)
        self.assertIsNone(result["error"])
        self.assertEqual([job["descriptionStatus"] for job in result["jobs"]], ["blocked"] * 3)

    @patch("worker.fetch_linkedin_description")
    @patch("worker.scrape_jobs")
    def test_linkedin_fetches_only_the_requested_batch_and_keeps_partial_results(self, listing, detail):
        listing.return_value.to_dict.return_value = [
            {"title": "Engineer", "job_url": f"https://www.linkedin.com/jobs/view/{job_id}/"}
            for job_id in range(100, 120)
        ]
        listing.return_value.attrs = {}
        request = json.dumps({
            "version": 1, "requestId": "test",
            "params": {"sources": ["linkedin"], "query": "engineer", "resultsWanted": 20, "fetchDescription": False},
        })
        complete = process_request(request)
        self.assertEqual(listing.call_args.kwargs["results_wanted"], 20)
        self.assertEqual(len(complete["jobs"]), 20)
        self.assertTrue(complete["hasMore"])

        listing.return_value.to_dict.return_value = listing.return_value.to_dict.return_value[:10]
        listing.return_value.attrs = {"errors": {"linkedin": "response status code 429"}}
        partial = process_request(request)
        self.assertEqual(len(partial["jobs"]), 10)
        self.assertFalse(partial["hasMore"])
        self.assertIsNone(partial["error"])
        self.assertEqual(partial["linkedinRetryAfterSeconds"], 300)
        self.assertEqual(partial["warnings"], ["linkedin: response status code 429"])
        detail.assert_not_called()

    @patch("worker.fetch_linkedin_description")
    @patch("worker.scrape_jobs")
    def test_rate_limited_search_skips_the_detail_pass(self, listing, detail):
        listing.return_value.to_dict.return_value = []
        listing.return_value.attrs = {"errors": {"linkedin": "response status code 429 (blocked: use a proxy)"}}
        result = process_request(json.dumps({
            "version": 1, "requestId": "test",
            "params": {"sources": ["linkedin"], "query": "engineer"},
        }))
        self.assertEqual(result["linkedinRetryAfterSeconds"], 300)
        detail.assert_not_called()
        self.assertNotIn("proxy", result["error"])


if __name__ == "__main__":
    unittest.main()
