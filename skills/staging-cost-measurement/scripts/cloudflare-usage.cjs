'use strict';

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
const LIMIT = 1000;

function query(dataset, selection, account, filters) {
  const filter = Object.entries(filters)
    .map(([name, value]) => name + ': ' + JSON.stringify(value)).join(', ');
  return 'query { viewer { accounts(filter: { accountTag: ' + JSON.stringify(account) +
    ' }) { ' + dataset + '(limit: ' + LIMIT + ', filter: { ' + filter + ' }) { ' +
    selection + ' } } } }';
}

async function readDataset(token, dataset, document, request = fetch) {
  const response = await request(GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: document }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const body = await response.json();
  const accounts = body.data?.viewer?.accounts;
  const rows = accounts?.[0]?.[dataset];
  if (body.errors?.length || accounts?.length !== 1 || !Array.isArray(rows) || rows.length >= LIMIT) {
    throw new Error('Cloudflare returned errors or incomplete coverage for ' + dataset);
  }
  return rows;
}

function usage(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid Cloudflare usage counter');
  return value;
}

async function collect({ token, account, start, end, sfuApp, turnKey, kvNamespace }, request = fetch) {
  const dates = { date_geq: start, date_leq: end };
  const times = {
    datetime_geq: start + 'T00:00:00Z',
    datetime_lt: new Date(Date.parse(end) + 86_400_000).toISOString(),
  };
  const meters = [
    ['kvOperations', 'kvOperationsAdaptiveGroups', 'dimensions { actionType } sum { requests }',
      dates, kvNamespace ? { namespaceId: kvNamespace } : {},
      rows => Object.fromEntries(rows.map(row => [row.dimensions.actionType, usage(row.sum.requests)]))],
    ['sfu', 'callsUsageAdaptiveGroups', 'sum { egressBytes }', dates, sfuApp ? { appId: sfuApp } : {},
      rows => ({ egressBytes: rows.reduce((sum, row) => sum + usage(row.sum.egressBytes), 0) })],
    ['turn', 'callsTurnUsageAdaptiveGroups', 'sum { egressBytes }', dates, turnKey ? { keyId: turnKey } : {},
      rows => ({ egressBytes: rows.reduce((sum, row) => sum + usage(row.sum.egressBytes), 0) })],
    ['workers', 'workersInvocationsAdaptive', 'dimensions { scriptName } sum { requests errors }',
      times, {}, rows => Object.fromEntries(rows.map(row => [row.dimensions.scriptName, {
        requests: usage(row.sum.requests), errors: usage(row.sum.errors),
      }]))],
    ['r2Operations', 'r2OperationsAdaptiveGroups', 'dimensions { actionType } sum { requests }',
      times, {}, rows => Object.fromEntries(rows.map(row => [row.dimensions.actionType, usage(row.sum.requests)]))],
  ];
  if (kvNamespace) {
    meters.push(['kvStorage', 'kvStorageAdaptiveGroups', 'dimensions { date } max { byteCount, keyCount }',
      dates, { namespaceId: kvNamespace }, rows => rows.map(row => ({ utcDay: row.dimensions.date,
        maxBytes: usage(row.max.byteCount), maxKeys: usage(row.max.keyCount) }))]);
  }
  const results = await Promise.all(meters.map(async ([name, dataset, selection, bounds, filter, summarize]) => {
    try {
      const rows = await readDataset(token, dataset, query(dataset, selection, account, { ...bounds, ...filter }), request);
      return [name, { status: 'observed', scope: Object.keys(filter).length ? 'selected resource' : 'account', usage: summarize(rows) }];
    } catch (error) {
      return [name, { status: 'unavailable', reason: error.message }];
    }
  }));
  return { startUtcDay: start, endUtcDayInclusive: end, meters: Object.fromEntries(results) };
}

function isUtcDay(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

async function main() {
  const [account, start, end, ...extra] = process.argv.slice(2);
  const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN;
  const { AGLIT_COST_SFU_APP_ID: sfuApp, AGLIT_COST_TURN_KEY_ID: turnKey,
    AGLIT_COST_KV_NAMESPACE_ID: kvNamespace } = process.env;
  const today = new Date().toISOString().slice(0, 10);
  if (extra.length || !/^[0-9a-f]{32}$/i.test(account) ||
      !isUtcDay(start) || !isUtcDay(end) || end < start || end >= today ||
      Date.parse(end) - Date.parse(start) >= 31 * 86_400_000 ||
      [sfuApp, turnKey, kvNamespace].some(id => id && !/^[0-9a-f]{32}$/i.test(id))) {
    throw new Error('Usage: cloudflare-usage.cjs ACCOUNT_ID START_UTC_DAY END_UTC_DAY (completed days, inclusive, up to 31 days)');
  }
  if (!token) throw new Error('Set CLOUDFLARE_ANALYTICS_TOKEN using existing private credential storage');
  const report = await collect({ token, account, start, end, sfuApp, turnKey, kvNamespace });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (Object.values(report.meters).some(meter => meter.status === 'unavailable')) process.exitCode = 2;
}

module.exports = { collect };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
