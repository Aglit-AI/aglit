#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const SEARCH_ANALYTICS_URL = 'https://www.googleapis.com/webmasters/v3/sites';
const IAM_CREDENTIALS_URL =
  'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts';
const DEFAULT_DAYS = 7;
const DEFAULT_ROW_LIMIT = 25000;
const DEFAULT_MIN_IMPRESSIONS = 20;
const DEFAULT_TOP_LIMIT = 10;
const DEFAULT_LOW_CTR_THRESHOLD = 0.03;

const toBase64Url = input =>
  Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const formatDate = date => {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const parseOptionalNumber = value => {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const printHelp = () => {
  console.log(`Google Search Console Daily Report

Usage:
  pnpm run seo:gsc:report -- --site-url sc-domain:aglit.ai [options]

Required:
  --site-url <value>               GSC property (e.g. sc-domain:aglit.ai or https://aglit.ai/)

Auth:
  GSC_SERVICE_ACCOUNT_KEY_PATH     Path to service-account JSON
  GSC_SERVICE_ACCOUNT_JSON         Inline service-account JSON
  GSC_ACCESS_TOKEN                 Optional explicit OAuth token
                                  (Cloud Run metadata credentials are auto-detected)

Core options:
  --days <1-90>                    Reporting window (default: ${DEFAULT_DAYS})
  --min-impressions <n>            Min impressions for low-CTR opportunities (default: ${DEFAULT_MIN_IMPRESSIONS})
  --row-limit <100-25000>          API pagination size (default: ${DEFAULT_ROW_LIMIT})
  --low-ctr-threshold <0-1>        CTR threshold (default: ${DEFAULT_LOW_CTR_THRESHOLD})
  --top <n>                        Number of rows shown in console summary (default: ${DEFAULT_TOP_LIMIT})
  --output <path>                  JSON output path
  --markdown-output <path>         Optional markdown report output path

Deploy gate options (optional):
  --max-low-ctr-pages <n>          Fail with exit code 2 if low-CTR pages exceed limit
  --max-low-ctr-impressions <n>    Fail with exit code 2 if low-CTR impressions exceed limit

Validation:
  --dry-run                        Validate config/date range without API calls
  -h, --help                       Show this help
`);
};

const parseArgs = argv => {
  const args = {
    siteUrl: process.env.GSC_SITE_URL || '',
    days: Number(process.env.GSC_DAYS || DEFAULT_DAYS),
    minImpressions: Number(process.env.GSC_MIN_IMPRESSIONS || DEFAULT_MIN_IMPRESSIONS),
    rowLimit: Number(process.env.GSC_ROW_LIMIT || DEFAULT_ROW_LIMIT),
    lowCtrThreshold: Number(process.env.GSC_LOW_CTR_THRESHOLD || DEFAULT_LOW_CTR_THRESHOLD),
    topLimit: Number(process.env.GSC_TOP_LIMIT || DEFAULT_TOP_LIMIT),
    maxLowCtrPages: parseOptionalNumber(process.env.GSC_MAX_LOW_CTR_PAGES),
    maxLowCtrImpressions: parseOptionalNumber(process.env.GSC_MAX_LOW_CTR_IMPRESSIONS),
    outputPath: process.env.GSC_OUTPUT_PATH || '',
    markdownOutputPath: process.env.GSC_MARKDOWN_OUTPUT_PATH || '',
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (token === '--site-url') {
      args.siteUrl = argv[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--days') {
      args.days = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--min-impressions') {
      args.minImpressions = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--row-limit') {
      args.rowLimit = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--low-ctr-threshold') {
      args.lowCtrThreshold = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--top') {
      args.topLimit = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--max-low-ctr-pages') {
      args.maxLowCtrPages = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--max-low-ctr-impressions') {
      args.maxLowCtrImpressions = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--output') {
      args.outputPath = argv[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--markdown-output') {
      args.markdownOutputPath = argv[i + 1] || '';
      i += 1;
    }
  }

  if (args.help) {
    return { help: true };
  }

  if (!args.siteUrl || !args.siteUrl.trim()) {
    throw new Error(
      'Missing site URL. Set GSC_SITE_URL or pass --site-url (e.g. sc-domain:aglit.ai or https://aglit.ai/).'
    );
  }

  if (!Number.isFinite(args.days) || args.days < 1 || args.days > 90) {
    throw new Error('--days must be between 1 and 90.');
  }

  if (!Number.isFinite(args.minImpressions) || args.minImpressions < 0) {
    throw new Error('--min-impressions must be >= 0.');
  }

  if (!Number.isFinite(args.rowLimit) || args.rowLimit < 100 || args.rowLimit > 25000) {
    throw new Error('--row-limit must be between 100 and 25000.');
  }

  if (!Number.isFinite(args.lowCtrThreshold) || args.lowCtrThreshold < 0 || args.lowCtrThreshold > 1) {
    throw new Error('--low-ctr-threshold must be between 0 and 1.');
  }

  if (!Number.isFinite(args.topLimit) || args.topLimit < 1 || args.topLimit > 200) {
    throw new Error('--top must be between 1 and 200.');
  }

  if (
    args.maxLowCtrPages !== null &&
    (!Number.isFinite(args.maxLowCtrPages) || args.maxLowCtrPages < 0)
  ) {
    throw new Error('--max-low-ctr-pages must be >= 0.');
  }

  if (
    args.maxLowCtrImpressions !== null &&
    (!Number.isFinite(args.maxLowCtrImpressions) || args.maxLowCtrImpressions < 0)
  ) {
    throw new Error('--max-low-ctr-impressions must be >= 0.');
  }

  return {
    help: false,
    dryRun: args.dryRun,
    siteUrl: args.siteUrl.trim(),
    days: Math.floor(args.days),
    minImpressions: Math.floor(args.minImpressions),
    rowLimit: Math.floor(args.rowLimit),
    lowCtrThreshold: args.lowCtrThreshold,
    topLimit: Math.floor(args.topLimit),
    maxLowCtrPages: args.maxLowCtrPages === null ? null : Math.floor(args.maxLowCtrPages),
    maxLowCtrImpressions:
      args.maxLowCtrImpressions === null ? null : Math.floor(args.maxLowCtrImpressions),
    outputPath: args.outputPath.trim(),
    markdownOutputPath: args.markdownOutputPath.trim(),
  };
};

const loadServiceAccount = ({ allowMissing = false } = {}) => {
  const inline = process.env.GSC_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) {
    let parsed;
    try {
      parsed = JSON.parse(inline);
    } catch {
      throw new Error('GSC_SERVICE_ACCOUNT_JSON is not valid JSON.');
    }
    if (!parsed.client_email || !parsed.private_key) {
      throw new Error('GSC_SERVICE_ACCOUNT_JSON is missing client_email or private_key.');
    }
    return parsed;
  }

  const keyPath =
    process.env.GSC_SERVICE_ACCOUNT_KEY_PATH?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
    '';

  if (!keyPath) {
    if (allowMissing) {
      return null;
    }
    throw new Error(
      'Missing service account key. Set GSC_SERVICE_ACCOUNT_KEY_PATH or GSC_SERVICE_ACCOUNT_JSON.'
    );
  }

  const resolvedPath = path.resolve(keyPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Service account key not found at ${resolvedPath}.`);
  }
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Service account key at ${resolvedPath} is not valid JSON.`);
  }

  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(`Service account key at ${resolvedPath} is missing client_email or private_key.`);
  }

  return parsed;
};

const fetchAccessTokenFromMetadata = async () => {
  const metadataUrl =
    process.env.GSC_METADATA_TOKEN_URL ||
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

  let response;
  try {
    response = await fetch(metadataUrl, {
      method: 'GET',
      headers: {
        'Metadata-Flavor': 'Google',
      },
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    return null;
  }

  const json = await response.json();
  if (typeof json.access_token === 'string' && json.access_token.length > 0) {
    return json.access_token;
  }

  return null;
};

const fetchScopedMetadataAccessToken = async () => {
  const baseToken = await fetchAccessTokenFromMetadata();
  if (!baseToken) {
    return null;
  }

  let emailResponse;
  try {
    emailResponse = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email',
      {
        method: 'GET',
        headers: {
          'Metadata-Flavor': 'Google',
        },
      }
    );
  } catch {
    return null;
  }

  if (!emailResponse.ok) {
    return null;
  }

  const serviceAccountEmail = (await emailResponse.text()).trim();
  if (!serviceAccountEmail) {
    return null;
  }

  const response = await fetch(
    `${IAM_CREDENTIALS_URL}/${encodeURIComponent(serviceAccountEmail)}:generateAccessToken`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${baseToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        scope: [WEBMASTERS_SCOPE],
      }),
    }
  );

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to mint scoped metadata access token: ${response.status} ${text}`);
  }

  const json = await response.json();
  if (typeof json.accessToken !== 'string' || json.accessToken.length === 0) {
    throw new Error('IAMCredentials response missing accessToken.');
  }

  return json.accessToken;
};

const createJwtAssertion = ({ client_email, private_key, token_uri }, scope) => {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: client_email,
    scope,
    aud: token_uri || OAUTH_TOKEN_URI,
    iat: now,
    exp: now + 3600,
  };

  const encodedHeader = toBase64Url(JSON.stringify(header));
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const unsigned = `${encodedHeader}.${encodedPayload}`;

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(private_key);

  return `${unsigned}.${toBase64Url(signature)}`;
};

const fetchAccessToken = async serviceAccount => {
  const assertion = createJwtAssertion(serviceAccount, WEBMASTERS_SCOPE);
  const response = await fetch(serviceAccount.token_uri || OAUTH_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to fetch OAuth token: ${response.status} ${text}`);
  }

  const json = await response.json();
  if (!json.access_token) {
    throw new Error('OAuth token response missing access_token.');
  }

  return json.access_token;
};

const resolveAccessToken = async () => {
  const explicitToken = process.env.GSC_ACCESS_TOKEN?.trim();
  if (explicitToken) {
    return {
      accessToken: explicitToken,
      authMode: 'explicit-token',
    };
  }

  const serviceAccount = loadServiceAccount({ allowMissing: true });
  if (serviceAccount) {
    const accessToken = await fetchAccessToken(serviceAccount);
    return {
      accessToken,
      authMode: 'service-account-key',
    };
  }

  const scopedMetadataToken = await fetchScopedMetadataAccessToken();
  if (scopedMetadataToken) {
    return {
      accessToken: scopedMetadataToken,
      authMode: 'gcp-metadata-service-account',
    };
  }

  throw new Error(
    'No auth method available. Provide GSC_SERVICE_ACCOUNT_KEY_PATH/GSC_SERVICE_ACCOUNT_JSON, GSC_ACCESS_TOKEN, or run on GCP with metadata service account credentials.'
  );
};

const querySearchAnalytics = async ({
  accessToken,
  siteUrl,
  startDate,
  endDate,
  rowLimit,
}) => {
  const encodedSiteUrl = encodeURIComponent(siteUrl);
  const baseUrl = `${SEARCH_ANALYTICS_URL}/${encodedSiteUrl}/searchAnalytics/query`;

  const rows = [];
  let startRow = 0;

  while (true) {
    const body = {
      startDate,
      endDate,
      dimensions: ['page', 'query'],
      rowLimit,
      startRow,
      searchType: 'web',
      dataState: 'final',
    };

    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Search Analytics query failed: ${response.status} ${text}`);
    }

    const json = await response.json();
    const batch = Array.isArray(json.rows) ? json.rows : [];
    rows.push(...batch);

    if (batch.length < rowLimit) {
      break;
    }

    startRow += rowLimit;
  }

  return rows;
};

const toNumber = value => (Number.isFinite(value) ? Number(value) : 0);

const aggregateByPage = rows => {
  const pageMap = new Map();

  for (const row of rows) {
    const keys = Array.isArray(row.keys) ? row.keys : [];
    const page = typeof keys[0] === 'string' ? keys[0] : '';
    const query = typeof keys[1] === 'string' ? keys[1] : '';
    if (!page) {
      continue;
    }

    const clicks = toNumber(row.clicks);
    const impressions = toNumber(row.impressions);
    const position = toNumber(row.position);

    if (!pageMap.has(page)) {
      pageMap.set(page, {
        page,
        clicks: 0,
        impressions: 0,
        weightedPosition: 0,
        topQueries: new Map(),
      });
    }

    const entry = pageMap.get(page);
    entry.clicks += clicks;
    entry.impressions += impressions;
    entry.weightedPosition += position * impressions;

    if (query) {
      if (!entry.topQueries.has(query)) {
        entry.topQueries.set(query, { query, clicks: 0, impressions: 0 });
      }
      const queryEntry = entry.topQueries.get(query);
      queryEntry.clicks += clicks;
      queryEntry.impressions += impressions;
    }
  }

  return Array.from(pageMap.values())
    .map(entry => {
      const ctr = entry.impressions > 0 ? entry.clicks / entry.impressions : 0;
      const avgPosition = entry.impressions > 0 ? entry.weightedPosition / entry.impressions : 0;
      const topQueries = Array.from(entry.topQueries.values())
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 5)
        .map(item => ({
          query: item.query,
          clicks: item.clicks,
          impressions: item.impressions,
          ctr: item.impressions > 0 ? item.clicks / item.impressions : 0,
        }));

      return {
        page: entry.page,
        clicks: entry.clicks,
        impressions: entry.impressions,
        ctr,
        avgPosition,
        topQueries,
      };
    })
    .sort((a, b) => b.impressions - a.impressions);
};

const aggregateByQuery = rows => {
  const queryMap = new Map();

  for (const row of rows) {
    const keys = Array.isArray(row.keys) ? row.keys : [];
    const query = typeof keys[1] === 'string' ? keys[1] : '';
    if (!query) {
      continue;
    }

    const clicks = toNumber(row.clicks);
    const impressions = toNumber(row.impressions);
    const position = toNumber(row.position);

    if (!queryMap.has(query)) {
      queryMap.set(query, {
        query,
        clicks: 0,
        impressions: 0,
        weightedPosition: 0,
      });
    }

    const entry = queryMap.get(query);
    entry.clicks += clicks;
    entry.impressions += impressions;
    entry.weightedPosition += position * impressions;
  }

  return Array.from(queryMap.values())
    .map(entry => ({
      query: entry.query,
      clicks: entry.clicks,
      impressions: entry.impressions,
      ctr: entry.impressions > 0 ? entry.clicks / entry.impressions : 0,
      avgPosition: entry.impressions > 0 ? entry.weightedPosition / entry.impressions : 0,
    }))
    .sort((a, b) => b.impressions - a.impressions);
};

const toTitleCase = value =>
  value
    .split(/\s+/)
    .filter(Boolean)
    .map(token => token.charAt(0).toUpperCase() + token.slice(1).toLowerCase())
    .join(' ');

const buildTitleMetaSuggestion = page => {
  const url = new URL(page);
  const pathname = url.pathname;

  if (pathname === '/') {
    return {
      title: 'Aglit AI | Let your computer work for you',
      description:
        'Let your computer work for you with Aglit AI, a secure computer agent for browser, app, and terminal automation.',
      reason: 'Homepage should keep the core tagline and clarify secure computer-agent intent.',
    };
  }

  if (pathname.startsWith('/blog/')) {
    const slug = pathname.replace('/blog/', '').replace(/\/+$/, '');
    const readable = toTitleCase(slug.replace(/-/g, ' '));
    return {
      title: `${readable} | Aglit AI Blog`,
      description:
        'Let your computer work for you with practical guidance on secure computer agents, approvals, and automation guardrails.',
      reason: 'Blog page has impressions but low CTR; tighten title to query language and brand.',
    };
  }

  if (pathname === '/security') {
    return {
      title: 'Security for AI Computer Agents | Aglit AI',
      description:
        'Let your computer work for you with approval-driven AI automation, scoped permissions, and auditable actions.',
      reason: 'Security page should map directly to buyer-intent search terms.',
    };
  }

  const readable = toTitleCase(pathname.replace(/^\//, '').replace(/-/g, ' '));
  return {
    title: `${readable} | Aglit AI`,
    description:
      'Let your computer work for you with Aglit AI, a secure computer agent platform with explicit approvals and scoped access.',
    reason: 'Default recommendation for low-CTR page with search visibility.',
  };
};

const ensureOutputPath = explicitPath => {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }

  const outDir = path.resolve('.tmp/seo');
  fs.mkdirSync(outDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(outDir, `gsc-report-${timestamp}.json`);
};

const buildMarkdownReport = ({
  siteUrl,
  startDate,
  endDate,
  topLimit,
  pageRows,
  queryRows,
  lowCtrPages,
  lowCtrThreshold,
  qualityGate,
}) => {
  const lines = [];
  lines.push('# Google Search Console Daily Report');
  lines.push('');
  lines.push(`- Site: \`${siteUrl}\``);
  lines.push(`- Date range: \`${startDate}\` -> \`${endDate}\``);
  lines.push(`- Pages: ${pageRows.length}`);
  lines.push(`- Queries: ${queryRows.length}`);
  lines.push(`- Low CTR threshold: ${(lowCtrThreshold * 100).toFixed(2)}%`);
  lines.push(`- Low-CTR opportunities: ${lowCtrPages.length}`);
  lines.push('');

  if (qualityGate) {
    lines.push(`## Quality Gate: ${qualityGate.passed ? 'PASS' : 'FAIL'}`);
    lines.push('');
    lines.push(`- Low-CTR page count: ${qualityGate.metrics.lowCtrPageCount}`);
    lines.push(`- Low-CTR impression total: ${qualityGate.metrics.lowCtrImpressions}`);
    if (qualityGate.limits.maxLowCtrPages !== null) {
      lines.push(`- Limit max low-CTR pages: ${qualityGate.limits.maxLowCtrPages}`);
    }
    if (qualityGate.limits.maxLowCtrImpressions !== null) {
      lines.push(
        `- Limit max low-CTR impressions: ${qualityGate.limits.maxLowCtrImpressions}`
      );
    }
    lines.push('');
    if (qualityGate.failures.length > 0) {
      lines.push('### Gate Failures');
      lines.push('');
      for (const failure of qualityGate.failures) {
        lines.push(`- ${failure}`);
      }
      lines.push('');
    }
  }

  lines.push(`## Top ${Math.min(topLimit, pageRows.length)} Pages by Impressions`);
  lines.push('');
  for (const row of pageRows.slice(0, topLimit)) {
    lines.push(
      `- ${row.page} | clicks=${row.clicks.toFixed(1)} | impressions=${row.impressions.toFixed(1)} | ctr=${(row.ctr * 100).toFixed(2)}% | position=${row.avgPosition.toFixed(2)}`
    );
  }
  lines.push('');

  lines.push(`## Top ${Math.min(topLimit, queryRows.length)} Queries by Impressions`);
  lines.push('');
  for (const row of queryRows.slice(0, topLimit)) {
    lines.push(
      `- ${row.query} | clicks=${row.clicks.toFixed(1)} | impressions=${row.impressions.toFixed(1)} | ctr=${(row.ctr * 100).toFixed(2)}% | position=${row.avgPosition.toFixed(2)}`
    );
  }
  lines.push('');

  lines.push(`## Low-CTR Opportunities (Top ${Math.min(topLimit, lowCtrPages.length)})`);
  lines.push('');
  for (const row of lowCtrPages.slice(0, topLimit)) {
    lines.push(
      `- ${row.page} | impressions=${row.impressions.toFixed(1)} | ctr=${(row.ctr * 100).toFixed(2)}%`
    );
    lines.push(`  - Suggested title: ${row.suggestion.title}`);
    lines.push(`  - Suggested description: ${row.suggestion.description}`);
  }
  lines.push('');

  return `${lines.join('\n')}\n`;
};

const printSummary = ({
  startDate,
  endDate,
  topLimit,
  lowCtrThreshold,
  pageRows,
  queryRows,
  lowCtrPages,
  qualityGate,
}) => {
  console.log('Google Search Console Daily Report');
  console.log(`Date range: ${startDate} -> ${endDate}`);
  console.log(`Rows: ${pageRows.length} pages, ${queryRows.length} queries`);
  console.log(`Low CTR threshold: ${(lowCtrThreshold * 100).toFixed(2)}%`);

  console.log(`\nTop pages by impressions (top ${Math.min(topLimit, pageRows.length)}):`);
  for (const row of pageRows.slice(0, topLimit)) {
    console.log(
      `- ${row.page} | clicks=${row.clicks.toFixed(1)} impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% position=${row.avgPosition.toFixed(2)}`
    );
  }

  console.log(`\nTop queries by impressions (top ${Math.min(topLimit, queryRows.length)}):`);
  for (const row of queryRows.slice(0, topLimit)) {
    console.log(
      `- ${row.query} | clicks=${row.clicks.toFixed(1)} impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% position=${row.avgPosition.toFixed(2)}`
    );
  }

  console.log(
    `\nLow-CTR opportunities (top ${Math.min(topLimit, lowCtrPages.length)}, impressions >= filter):`
  );
  for (const row of lowCtrPages.slice(0, topLimit)) {
    console.log(
      `- ${row.page} | impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% suggestedTitle="${row.suggestion.title}"`
    );
  }

  if (qualityGate) {
    console.log(`\nQuality gate: ${qualityGate.passed ? 'PASS' : 'FAIL'}`);
    if (qualityGate.failures.length > 0) {
      for (const failure of qualityGate.failures) {
        console.log(`- ${failure}`);
      }
    }
  }
};

const run = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const endDate = new Date();
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - (args.days - 1));

  const startDateString = formatDate(startDate);
  const endDateString = formatDate(endDate);

  if (args.dryRun) {
    const account = loadServiceAccount({ allowMissing: true });
    const hasExplicitToken =
      typeof process.env.GSC_ACCESS_TOKEN === 'string' &&
      process.env.GSC_ACCESS_TOKEN.trim().length > 0;
    const authHint = hasExplicitToken
      ? 'explicit-token'
      : account
        ? 'service-account-key'
        : 'gcp-metadata-if-available';
    console.log('gsc-daily-report dry-run');
    console.log(`- siteUrl: ${args.siteUrl}`);
    console.log(`- dateRange: ${startDateString} -> ${endDateString} (${args.days} day(s))`);
    console.log(`- rowLimit: ${args.rowLimit}`);
    console.log(`- minImpressions: ${args.minImpressions}`);
    console.log(`- lowCtrThreshold: ${(args.lowCtrThreshold * 100).toFixed(2)}%`);
    console.log(`- authModeHint: ${authHint}`);
    console.log(`- jsonOutput: ${ensureOutputPath(args.outputPath)}`);
    if (args.markdownOutputPath) {
      console.log(`- markdownOutput: ${path.resolve(args.markdownOutputPath)}`);
    }
    return;
  }

  const { accessToken, authMode } = await resolveAccessToken();
  const rows = await querySearchAnalytics({
    accessToken,
    siteUrl: args.siteUrl,
    startDate: startDateString,
    endDate: endDateString,
    rowLimit: args.rowLimit,
  });

  const pageRows = aggregateByPage(rows);
  const queryRows = aggregateByQuery(rows);

  const lowCtrPages = pageRows
    .filter(row => row.impressions >= args.minImpressions && row.ctr < args.lowCtrThreshold)
    .map(row => ({
      ...row,
      suggestion: buildTitleMetaSuggestion(row.page),
    }))
    .sort((a, b) => b.impressions - a.impressions);

  const lowCtrImpressions = lowCtrPages.reduce((sum, row) => sum + row.impressions, 0);
  const qualityGateFailures = [];

  if (args.maxLowCtrPages !== null && lowCtrPages.length > args.maxLowCtrPages) {
    qualityGateFailures.push(
      `lowCtrPages=${lowCtrPages.length} exceeded maxLowCtrPages=${args.maxLowCtrPages}`
    );
  }

  if (args.maxLowCtrImpressions !== null && lowCtrImpressions > args.maxLowCtrImpressions) {
    qualityGateFailures.push(
      `lowCtrImpressions=${lowCtrImpressions.toFixed(1)} exceeded maxLowCtrImpressions=${args.maxLowCtrImpressions}`
    );
  }

  const qualityGate = {
    passed: qualityGateFailures.length === 0,
    limits: {
      maxLowCtrPages: args.maxLowCtrPages,
      maxLowCtrImpressions: args.maxLowCtrImpressions,
    },
    metrics: {
      lowCtrPageCount: lowCtrPages.length,
      lowCtrImpressions,
    },
    failures: qualityGateFailures,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    siteUrl: args.siteUrl,
    range: {
      startDate: startDateString,
      endDate: endDateString,
      days: args.days,
    },
    totals: {
      pages: pageRows.length,
      queries: queryRows.length,
      lowCtrPages: lowCtrPages.length,
      lowCtrImpressions,
    },
    thresholds: {
      minImpressions: args.minImpressions,
      lowCtrThreshold: args.lowCtrThreshold,
      maxLowCtrPages: args.maxLowCtrPages,
      maxLowCtrImpressions: args.maxLowCtrImpressions,
    },
    qualityGate,
    authMode,
    pageRows,
    queryRows,
    lowCtrPages,
  };

  const outputPath = ensureOutputPath(args.outputPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  printSummary({
    startDate: startDateString,
    endDate: endDateString,
    topLimit: args.topLimit,
    lowCtrThreshold: args.lowCtrThreshold,
    pageRows,
    queryRows,
    lowCtrPages,
    qualityGate,
  });

  if (args.markdownOutputPath) {
    const markdownPath = path.resolve(args.markdownOutputPath);
    fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
    const markdown = buildMarkdownReport({
      siteUrl: args.siteUrl,
      startDate: startDateString,
      endDate: endDateString,
      topLimit: args.topLimit,
      pageRows,
      queryRows,
      lowCtrPages,
      lowCtrThreshold: args.lowCtrThreshold,
      qualityGate,
    });
    fs.writeFileSync(markdownPath, markdown, 'utf8');
    console.log(`Saved markdown report: ${markdownPath}`);
  }

  console.log(`\nSaved report: ${outputPath}`);

  if (!qualityGate.passed) {
    console.error('\nDeploy gate failed based on configured limits.');
    process.exit(2);
  }
};

run().catch(error => {
  console.error('gsc-daily-report failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
