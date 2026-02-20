#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const SEARCH_ANALYTICS_URL = 'https://www.googleapis.com/webmasters/v3/sites';
const DEFAULT_DAYS = 7;
const DEFAULT_ROW_LIMIT = 25000;
const DEFAULT_MIN_IMPRESSIONS = 20;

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

const parseArgs = argv => {
  const args = {
    siteUrl: process.env.GSC_SITE_URL || '',
    days: Number(process.env.GSC_DAYS || DEFAULT_DAYS),
    minImpressions: Number(process.env.GSC_MIN_IMPRESSIONS || DEFAULT_MIN_IMPRESSIONS),
    rowLimit: Number(process.env.GSC_ROW_LIMIT || DEFAULT_ROW_LIMIT),
    outputPath: process.env.GSC_OUTPUT_PATH || '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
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
    if (token === '--output') {
      args.outputPath = argv[i + 1] || '';
      i += 1;
    }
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

  return {
    siteUrl: args.siteUrl.trim(),
    days: Math.floor(args.days),
    minImpressions: Math.floor(args.minImpressions),
    rowLimit: Math.floor(args.rowLimit),
    outputPath: args.outputPath.trim(),
  };
};

const loadServiceAccount = () => {
  const inline = process.env.GSC_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) {
    const parsed = JSON.parse(inline);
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
    throw new Error(
      'Missing service account key. Set GSC_SERVICE_ACCOUNT_KEY_PATH or GSC_SERVICE_ACCOUNT_JSON.'
    );
  }

  const resolvedPath = path.resolve(keyPath);
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const parsed = JSON.parse(raw);

  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(`Service account key at ${resolvedPath} is missing client_email or private_key.`);
  }

  return parsed;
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

const printSummary = ({ startDate, endDate, pageRows, queryRows, lowCtrPages }) => {
  console.log('Google Search Console Daily Report');
  console.log(`Date range: ${startDate} -> ${endDate}`);
  console.log(`Rows: ${pageRows.length} pages, ${queryRows.length} queries`);

  console.log('\nTop pages by impressions:');
  for (const row of pageRows.slice(0, 10)) {
    console.log(
      `- ${row.page} | clicks=${row.clicks.toFixed(1)} impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% position=${row.avgPosition.toFixed(2)}`
    );
  }

  console.log('\nTop queries by impressions:');
  for (const row of queryRows.slice(0, 10)) {
    console.log(
      `- ${row.query} | clicks=${row.clicks.toFixed(1)} impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% position=${row.avgPosition.toFixed(2)}`
    );
  }

  console.log('\nLow-CTR opportunities (high impressions):');
  for (const row of lowCtrPages.slice(0, 10)) {
    console.log(
      `- ${row.page} | impressions=${row.impressions.toFixed(1)} ctr=${(row.ctr * 100).toFixed(2)}% suggestedTitle="${row.suggestion.title}"`
    );
  }
};

const run = async () => {
  const args = parseArgs(process.argv.slice(2));
  const serviceAccount = loadServiceAccount();

  const endDate = new Date();
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - (args.days - 1));

  const startDateString = formatDate(startDate);
  const endDateString = formatDate(endDate);

  const accessToken = await fetchAccessToken(serviceAccount);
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
    .filter(row => row.impressions >= args.minImpressions && row.ctr < 0.03)
    .map(row => ({
      ...row,
      suggestion: buildTitleMetaSuggestion(row.page),
    }))
    .sort((a, b) => b.impressions - a.impressions);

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
    },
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
    pageRows,
    queryRows,
    lowCtrPages,
  });

  console.log(`\nSaved report: ${outputPath}`);
};

run().catch(error => {
  console.error('gsc-daily-report failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
