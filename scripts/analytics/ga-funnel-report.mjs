#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const ANALYTICS_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const ANALYTICS_DATA_URL = 'https://analyticsdata.googleapis.com/v1beta/properties';
const DEFAULT_DAYS = 14;
const DEFAULT_SUCCESS_DIMENSION = 'customEvent:success';

const HELP_TEXT = `
GA4 Funnel Report

Required:
  --property-id <id>          GA4 property ID (or GA4_PROPERTY_ID env var)

Optional:
  --days <n>                  Lookback days ending yesterday (default: ${DEFAULT_DAYS})
  --success-dimension <name>  Event-scoped custom dimension for chat_respond_to_user success/failure
                              (default: ${DEFAULT_SUCCESS_DIMENSION})
  --output <path>             Output JSON path (default: .tmp/analytics/ga-funnel-report-*.json)

Auth options (service account):
  GA4_SERVICE_ACCOUNT_KEY_PATH
  GA4_SERVICE_ACCOUNT_JSON
  GOOGLE_APPLICATION_CREDENTIALS

Example:
  node scripts/analytics/ga-funnel-report.mjs --property-id 123456789 --days 30
`;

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
    propertyId: process.env.GA4_PROPERTY_ID || '',
    days: Number(process.env.GA4_DAYS || DEFAULT_DAYS),
    outputPath: process.env.GA4_OUTPUT_PATH || '',
    successDimension: process.env.GA4_SUCCESS_DIMENSION || DEFAULT_SUCCESS_DIMENSION,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      return { help: true };
    }
    if (token === '--property-id') {
      args.propertyId = argv[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--days') {
      args.days = Number(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === '--output') {
      args.outputPath = argv[i + 1] || '';
      i += 1;
      continue;
    }
    if (token === '--success-dimension') {
      args.successDimension = argv[i + 1] || '';
      i += 1;
    }
  }

  if (!args.propertyId || !args.propertyId.trim()) {
    throw new Error('Missing property ID. Set GA4_PROPERTY_ID or pass --property-id.');
  }
  if (!Number.isFinite(args.days) || args.days < 1 || args.days > 90) {
    throw new Error('--days must be between 1 and 90.');
  }
  if (!args.successDimension || !args.successDimension.trim()) {
    throw new Error('--success-dimension must be a non-empty string.');
  }

  return {
    help: false,
    propertyId: args.propertyId.trim(),
    days: Math.floor(args.days),
    outputPath: args.outputPath.trim(),
    successDimension: args.successDimension.trim(),
  };
};

const loadServiceAccount = () => {
  const inline = process.env.GA4_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) {
    const parsed = JSON.parse(inline);
    if (!parsed.client_email || !parsed.private_key) {
      throw new Error('GA4_SERVICE_ACCOUNT_JSON is missing client_email or private_key.');
    }
    return parsed;
  }

  const keyPath =
    process.env.GA4_SERVICE_ACCOUNT_KEY_PATH?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
    '';
  if (!keyPath) {
    throw new Error(
      'Missing service account key. Set GA4_SERVICE_ACCOUNT_KEY_PATH or GA4_SERVICE_ACCOUNT_JSON.'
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
  const assertion = createJwtAssertion(serviceAccount, ANALYTICS_SCOPE);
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

const toNumber = value => (Number.isFinite(value) ? Number(value) : 0);

const buildExactStringFilter = (fieldName, value) => ({
  filter: {
    fieldName,
    stringFilter: {
      matchType: 'EXACT',
      value,
      caseSensitive: false,
    },
  },
});

const buildEventFilterExpression = ({ eventName, paramDimension, paramValue }) => {
  const expressions = [buildExactStringFilter('eventName', eventName)];
  if (paramDimension && typeof paramValue === 'string') {
    expressions.push(buildExactStringFilter(paramDimension, paramValue));
  }

  if (expressions.length === 1) {
    return expressions[0];
  }
  return {
    andGroup: {
      expressions,
    },
  };
};

const runReport = async ({
  accessToken,
  propertyId,
  startDate,
  endDate,
  filterExpression,
}) => {
  const response = await fetch(`${ANALYTICS_DATA_URL}/${encodeURIComponent(propertyId)}:runReport`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      metrics: [{ name: 'eventCount' }, { name: 'totalUsers' }],
      ...(filterExpression ? { dimensionFilter: filterExpression } : {}),
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GA runReport failed: ${response.status} ${text}`);
  }

  const json = await response.json();
  const row = Array.isArray(json.rows) ? json.rows[0] : undefined;
  const metricValues = Array.isArray(row?.metricValues) ? row.metricValues : [];
  const eventCount = toNumber(Number(metricValues[0]?.value ?? 0));
  const totalUsers = toNumber(Number(metricValues[1]?.value ?? 0));
  return { eventCount, totalUsers };
};

const percent = (numerator, denominator) =>
  denominator > 0 ? Number(((numerator / denominator) * 100).toFixed(2)) : 0;

const ensureOutputPath = explicitPath => {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  const outDir = path.resolve('.tmp/analytics');
  fs.mkdirSync(outDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(outDir, `ga-funnel-report-${timestamp}.json`);
};

const buildStage = ({ key, label, eventName, filter }) => ({
  key,
  label,
  eventName,
  filter,
});

const run = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP_TEXT.trim());
    return;
  }

  const serviceAccount = loadServiceAccount();
  const accessToken = await fetchAccessToken(serviceAccount);

  const endDate = new Date();
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - (args.days - 1));

  const startDateString = formatDate(startDate);
  const endDateString = formatDate(endDate);

  const stages = [
    buildStage({
      key: 'respond_success',
      label: 'Respond To User Success',
      eventName: 'chat_respond_to_user',
      filter: { eventName: 'chat_respond_to_user', paramDimension: args.successDimension, paramValue: '1' },
    }),
    buildStage({
      key: 'begin_checkout',
      label: 'Begin Checkout',
      eventName: 'begin_checkout',
      filter: { eventName: 'begin_checkout' },
    }),
    buildStage({
      key: 'checkout_success_page',
      label: 'Checkout Success Page',
      eventName: 'subscription_checkout_success',
      filter: { eventName: 'subscription_checkout_success' },
    }),
    buildStage({
      key: 'purchase',
      label: 'Purchase (Charge Succeeded)',
      eventName: 'purchase',
      filter: { eventName: 'purchase' },
    }),
  ];

  const failureStages = [
    buildStage({
      key: 'respond_failure',
      label: 'Respond To User Failure',
      eventName: 'chat_respond_to_user',
      filter: { eventName: 'chat_respond_to_user', paramDimension: args.successDimension, paramValue: '0' },
    }),
    buildStage({
      key: 'provider_error',
      label: 'Provider Error',
      eventName: 'provider_error',
      filter: { eventName: 'provider_error' },
    }),
    buildStage({
      key: 'checkout_cancelled',
      label: 'Checkout Cancelled',
      eventName: 'subscription_checkout_cancelled',
      filter: { eventName: 'subscription_checkout_cancelled' },
    }),
    buildStage({
      key: 'charge_failed',
      label: 'Charge Failed',
      eventName: 'subscription_charge_failed',
      filter: { eventName: 'subscription_charge_failed' },
    }),
  ];

  const stageResults = [];
  for (const stage of stages) {
    const metrics = await runReport({
      accessToken,
      propertyId: args.propertyId,
      startDate: startDateString,
      endDate: endDateString,
      filterExpression: buildEventFilterExpression(stage.filter),
    });
    stageResults.push({
      ...stage,
      eventCount: metrics.eventCount,
      totalUsers: metrics.totalUsers,
    });
  }

  const failureResults = [];
  for (const stage of failureStages) {
    const metrics = await runReport({
      accessToken,
      propertyId: args.propertyId,
      startDate: startDateString,
      endDate: endDateString,
      filterExpression: buildEventFilterExpression(stage.filter),
    });
    failureResults.push({
      ...stage,
      eventCount: metrics.eventCount,
      totalUsers: metrics.totalUsers,
    });
  }

  const funnelSummary = stageResults.map((stage, index) => {
    const prev = index > 0 ? stageResults[index - 1] : null;
    const stepConversionRate = prev ? percent(stage.eventCount, prev.eventCount) : 100;
    const cumulativeConversionRate = percent(stage.eventCount, stageResults[0]?.eventCount ?? 0);
    const dropOffCount = prev ? Math.max(0, prev.eventCount - stage.eventCount) : 0;
    const dropOffRate = prev ? percent(dropOffCount, prev.eventCount) : 0;
    return {
      key: stage.key,
      label: stage.label,
      eventName: stage.eventName,
      eventCount: stage.eventCount,
      totalUsers: stage.totalUsers,
      stepConversionRate,
      cumulativeConversionRate,
      dropOffCount,
      dropOffRate,
    };
  });

  const respondSuccess = stageResults.find(stage => stage.key === 'respond_success')?.eventCount ?? 0;
  const failureSummary = failureResults.map(stage => ({
    key: stage.key,
    label: stage.label,
    eventName: stage.eventName,
    eventCount: stage.eventCount,
    totalUsers: stage.totalUsers,
    rateVsRespondSuccess: percent(stage.eventCount, respondSuccess),
  }));

  const report = {
    generatedAt: new Date().toISOString(),
    propertyId: args.propertyId,
    range: {
      startDate: startDateString,
      endDate: endDateString,
      days: args.days,
    },
    configuration: {
      successDimension: args.successDimension,
      notes: [
        'Respond success/failure relies on an event-scoped custom dimension for parameter "success".',
        'If respond_success is zero but chat responses exist, verify customEvent:success is registered in GA4.',
      ],
    },
    funnelSummary,
    failureSummary,
  };

  const outputPath = ensureOutputPath(args.outputPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('GA4 Funnel Report');
  console.log(`Property: ${args.propertyId}`);
  console.log(`Range: ${startDateString} -> ${endDateString}`);
  console.log('\nPrimary funnel:');
  for (const stage of funnelSummary) {
    console.log(
      `- ${stage.label}: events=${stage.eventCount} users=${stage.totalUsers} stepConv=${stage.stepConversionRate}% dropOff=${stage.dropOffRate}%`
    );
  }

  console.log('\nFailure indicators:');
  for (const stage of failureSummary) {
    console.log(
      `- ${stage.label}: events=${stage.eventCount} users=${stage.totalUsers} vsRespondSuccess=${stage.rateVsRespondSuccess}%`
    );
  }

  console.log(`\nSaved report: ${outputPath}`);
};

run().catch(error => {
  console.error(
    'ga-funnel-report failed:',
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});

