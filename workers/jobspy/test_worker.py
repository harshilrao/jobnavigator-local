import json
import unittest
from unittest.mock import MagicMock, patch

from worker import fetch_linkedin_description, linkedin_description, linkedin_job_id, process_request, scrape_source


class LinkedInDescriptionTest(unittest.TestCase):
    def test_parses_structured_and_visible_descriptions(self):
        structured = {"@graph": [{"@type": "JobPosting", "description": "<p>Build dashboards.</p><ul><li>TypeScript</li></ul>"}]}
        html = f'<script type="application/ld+json">{json.dumps(structured)}</script>'
        self.assertEqual(linkedin_description(html), "Build dashboards.\nTypeScript")
        self.assertEqual(linkedin_description('<div class="show-more-less-html__markup"><p>Maintain pipelines.</p></div>'), "Maintain pipelines.")
        self.assertEqual(linkedin_description("<h1>Sign in to view jobs</h1>"), "")

    def test_accepts_only_linkedin_job_urls(self):
        self.assertEqual(linkedin_job_id("https://ca.linkedin.com/jobs/view/software-developer-123/?trk=board"), "123")
        self.assertIsNone(linkedin_job_id("https://linkedin.com.example.org/jobs/view/123"))
        self.assertIsNone(linkedin_job_id("https://www.linkedin.com/company/example/jobs"))
        self.assertIsNone(linkedin_job_id("https://user@www.linkedin.com/jobs/view/123"))

    @patch("worker.fetch_linkedin_description", return_value=("Develop pipelines.", "complete"))
    @patch("worker.scrape_jobs")
    def test_enriches_each_requested_linkedin_description(self, listing, detail):
        listing.return_value.to_dict.return_value = [
            {"title": "Engineer", "job_url": "https://www.linkedin.com/jobs/view/123/"},
        ]
        listing.return_value.attrs = {}
        jobs, _, _, _ = scrape_source("linkedin", {"query": "engineer"}, 10)
        self.assertFalse(listing.call_args.kwargs["fetch_description"])
        detail.assert_called_once_with("123")
        self.assertEqual(jobs[0]["description"], "Develop pipelines.")
        self.assertEqual(jobs[0]["descriptionStatus"], "complete")

        detail.reset_mock()
        jobs, _, _, _ = scrape_source("linkedin", {"query": "engineer", "fetchDescription": False}, 10)
        detail.assert_not_called()
        self.assertEqual(jobs[0]["descriptionStatus"], "missing")

    @patch("worker.fetch_linkedin_description", return_value=("", "blocked"))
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
        self.assertEqual(fetch_linkedin_description("123"), ("Build reports.", "complete"))
        self.assertEqual(request.call_args.args[0], canonical)

        request.reset_mock()
        redirect.headers = {"Location": "https://www.linkedin.com/jobs/view/999"}
        request.side_effect = [redirect]
        self.assertEqual(fetch_linkedin_description("123"), ("", "missing"))
        request.assert_called_once()


if __name__ == "__main__":
    unittest.main()
