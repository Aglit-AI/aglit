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

## 2) Google Search Console website workflows

Use `p1_browser_use` to open Search Console, inspect the correct property, and submit or inspect URLs through its native browser APIs. Preserve the authenticated tab and capture proof of the visible outcome. The API-backed scheduled report above remains available independently of browser control.

## 3) Bing and IndexNow

ChatGPT search and Copilot find pages mostly through Bing, so keep aglit.ai fresh there.

- Bing Webmaster Tools has the site imported from the Search Console property above, with `https://aglit.ai/sitemap.xml` submitted.
- IndexNow key: `packages/web-app/public/<32-hex>.txt` (the file name is the key; served at `https://aglit.ai/<key>.txt`). Keep exactly one such file.
- After a Production web deploy that adds or changes pages, run `node scripts/seo/indexnow-ping.mjs` to submit every sitemap URL plus `llms.txt`, or pass specific URLs. It refuses to run until the key file is live.
