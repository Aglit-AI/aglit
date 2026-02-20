# SEO Operations

## 1) Daily Google Search Console report

Script: `scripts/seo/gsc-daily-report.mjs`

Required env:
- `GSC_SITE_URL` (example: `sc-domain:aglit.ai` or `https://aglit.ai/`)
- `GSC_SERVICE_ACCOUNT_KEY_PATH` (path to service-account JSON with Search Console access)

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
- `GSC_OUTPUT_PATH` (default `.tmp/seo/gsc-report-<timestamp>.json`)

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
npx tsx packages/web-tools/src/tools/custom_web_google_search_console/custom_google_search_console.e2e.test.ts
```

Optional env for dry-run sitemap test:
- `GSC_E2E_PROPERTY_URL` (enables `submit_sitemap` dry-run check)
- `GSC_E2E_SITEMAP_URL` (default `sitemap.xml`)
