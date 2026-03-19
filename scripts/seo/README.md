# SEO Operations

## 1) Daily Google Search Console report

Script: `scripts/seo/gsc-daily-report.mjs`

Required env:
- `GSC_SITE_URL` (example: `sc-domain:aglit.ai` or `https://aglit.ai/`)
- One auth method:
  - `GSC_SERVICE_ACCOUNT_KEY_PATH` (path to service-account JSON with Search Console access), or
  - `GSC_SERVICE_ACCOUNT_JSON` (inline JSON), or
  - Run on GCP with metadata service-account credentials (Cloud Run/GCE)

Run:
```bash
GSC_SITE_URL="sc-domain:aglit.ai" \
GSC_SERVICE_ACCOUNT_KEY_PATH="/ABS/PATH/service-account.json" \
pnpm run seo:gsc:report
```

Optional:
- `GSC_DAYS` (default `7`)
- `GSC_MIN_IMPRESSIONS` (default `20`)
- `GSC_ROW_LIMIT` (default `25000`)
- `GSC_LOW_CTR_THRESHOLD` (default `0.03`)
- `GSC_TOP_LIMIT` (default `10`)
- `GSC_OUTPUT_PATH` (default `.tmp/seo/gsc-report-<timestamp>.json`)
- `GSC_MARKDOWN_OUTPUT_PATH` (optional markdown report output)
- `GSC_MAX_LOW_CTR_PAGES` (optional deploy gate limit; exits with code `2` when exceeded)
- `GSC_MAX_LOW_CTR_IMPRESSIONS` (optional deploy gate limit; exits with code `2` when exceeded)

Useful flags:
- `--dry-run` validates config/date-range without API calls
- `--help` prints full CLI usage

Example dry-run:
```bash
GSC_SITE_URL="sc-domain:aglit.ai" \
pnpm run seo:gsc:report -- --dry-run
```

Example deploy gate:
```bash
GSC_SITE_URL="sc-domain:aglit.ai" \
GSC_SERVICE_ACCOUNT_KEY_PATH="/ABS/PATH/service-account.json" \
GSC_MAX_LOW_CTR_PAGES=20 \
GSC_MAX_LOW_CTR_IMPRESSIONS=5000 \
pnpm run seo:gsc:report
```

## 1b) Deploy on GCP (Cloud Run Job + Cloud Scheduler)

Script: `scripts/seo/deploy-gsc-cloud-run.sh`

What it provisions:
- required APIs (`run`, `cloudscheduler`, `artifactregistry`, `cloudbuild`, `iam`)
- Artifact Registry repo + container build
- Cloud Run Job for `gsc-daily-report`
- Cloud Scheduler HTTP trigger to run the job daily
- IAM binding for scheduler service account to invoke the job

Run (defaults to `sc-domain:aglit.ai`, daily at `14:00 UTC`):
```bash
scripts/seo/deploy-gsc-cloud-run.sh
```

Preview without changes:
```bash
scripts/seo/deploy-gsc-cloud-run.sh --dry-run
```

Common overrides:
```bash
scripts/seo/deploy-gsc-cloud-run.sh \
  --project-id YOUR_PROJECT \
  --region us-central1 \
  --site-url sc-domain:aglit.ai \
  --schedule "0 15 * * *" \
  --time-zone "America/Los_Angeles" \
  --max-low-ctr-pages 20 \
  --max-low-ctr-impressions 5000
```

Important:
- Add the runtime service account (printed by the script) as a user/owner in Google Search Console for the target property.
- If that access is missing, the job will deploy but report executions will fail with Search Console authorization errors.

## 2) Google Search Console custom web tool

Tool ID: `custom_web_google_search_console`

Key actions:
- `open`
- `open_sitemaps`
- `submit_sitemap`
- `inspect_url`

Example payload to submit sitemap:
```json
{
  "action": "submit_sitemap",
  "propertyUrl": "https://aglit.ai/",
  "sitemapUrl": "sitemap.xml"
}
```

Notes:
- The tool expects an authenticated Google session in the target browser profile.
- Use `"dryRun": true` to validate selectors without clicking submit.

## 3) Tool E2E test

```bash
npx tsx packages/default-workspace/src/tools/custom_web_google_search_console/custom_google_search_console.e2e.test.ts
```

Optional env for dry-run sitemap test:
- `GSC_E2E_PROPERTY_URL` (enables `submit_sitemap` dry-run check)
- `GSC_E2E_SITEMAP_URL` (default `sitemap.xml`)
