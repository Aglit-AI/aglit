#!/usr/bin/env node

import readline from 'node:readline';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (!arg.startsWith('--')) {
    continue;
  }
  const key = arg.slice(2);
  const next = process.argv[index + 1];
  if (next && !next.startsWith('--')) {
    args.set(key, next);
    index += 1;
  } else {
    args.set(key, '1');
  }
}

const sinceMinutes = Number.parseInt(args.get('since-minutes') || '60', 10);
const groupBy = (args.get('group-by') || 'deviceId,email,model')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const cutoffMs =
  Number.isFinite(sinceMinutes) && sinceMinutes > 0
    ? Date.now() - sinceMinutes * 60 * 1000
    : 0;

const keyValue = (row, key) => {
  if (key === 'minute') return String(row.startedAt || '').slice(0, 16) || 'missing';
  if (key === 'hour') return String(row.startedAt || '').slice(0, 13) || 'missing';
  if (key === 'email') return row.authenticatedUserEmail || 'missing';
  if (key === 'model') return row.requestedModel || 'missing';
  if (key === 'reasoning') return row.requestedReasoningEffort || 'missing';
  if (key === 'serviceTier') return row.requestedServiceTier || 'missing';
  if (key === 'account') return row.codexAccountId || row.codexHome || 'missing';
  if (key === 'pool') return row.modelAccountPoolId || 'missing';
  if (key === 'status') return String(row.statusCode || 'missing');
  if (key === 'retry') {
    return row.upstreamAttempts > 1 || row.retriedAfter401 || row.rotatedAfterQuota ? 'true' : 'false';
  }
  if (key === 'failed') return row.statusCode >= 400 ? 'true' : 'false';
  if (key === 'serviceTierRewrite') {
    return row.serviceTierRewrite?.applied === true
      ? 'applied'
      : row.serviceTierRewrite?.enabled === true
        ? 'enabled_not_applied'
        : 'disabled';
  }
  if (key === 'inputKind') return row.requestShape?.inputKind || 'missing';
  if (key === 'hasPreviousResponse') {
    return row.requestShape?.previousResponseIdPresent === true
      ? 'true'
      : row.requestShape?.previousResponseIdPresent === false
        ? 'false'
        : 'missing';
  }
  if (key === 'stream') {
    return row.requestShape?.stream === true
      ? 'true'
      : row.requestShape?.stream === false
        ? 'false'
        : 'missing';
  }
  const value = row[key];
  return typeof value === 'string' && value ? value : 'missing';
};

const emptyGroup = key => ({
  key,
  requests: 0,
  statuses: {},
  requestBytes: 0,
  responseBytes: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cachedInputTokens: 0,
  reasoningOutputTokens: 0,
  usageRows: 0,
  previousResponseRows: 0,
  inputItemRows: 0,
  inputItems: 0,
  maxInputItems: 0,
  maxInputItemBytes: 0,
  totalInputItemBytes: 0,
  failedRows: 0,
  retriedRows: 0,
  rotatedAfterQuotaRows: 0,
  serviceTierRewriteRows: 0,
});

const groups = new Map();
let totalRows = 0;

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.includes('"model_proxy_request"')) {
    return;
  }
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  const timestampMs = Date.parse(row.startedAt || '');
  if (cutoffMs && (!Number.isFinite(timestampMs) || timestampMs < cutoffMs)) {
    return;
  }
  totalRows += 1;
  const key = groupBy.map(part => `${part}=${keyValue(row, part)}`).join(' ');
  const group = groups.get(key) || emptyGroup(key);
  groups.set(key, group);
  group.requests += 1;
  group.statuses[row.statusCode || 'missing'] = (group.statuses[row.statusCode || 'missing'] || 0) + 1;
  group.requestBytes += row.bodyByteLength || 0;
  group.responseBytes += row.responseByteLength || 0;
  if (row.statusCode >= 400) {
    group.failedRows += 1;
  }
  if (row.upstreamAttempts > 1 || row.retriedAfter401 || row.rotatedAfterQuota) {
    group.retriedRows += 1;
  }
  if (row.rotatedAfterQuota) {
    group.rotatedAfterQuotaRows += 1;
  }
  if (row.serviceTierRewrite?.applied) {
    group.serviceTierRewriteRows += 1;
  }
  if (row.requestShape) {
    if (row.requestShape.previousResponseIdPresent) {
      group.previousResponseRows += 1;
    }
    if (typeof row.requestShape.inputItems === 'number') {
      group.inputItemRows += 1;
      group.inputItems += row.requestShape.inputItems;
      group.maxInputItems = Math.max(group.maxInputItems, row.requestShape.inputItems);
    }
    group.maxInputItemBytes = Math.max(
      group.maxInputItemBytes,
      row.requestShape.maxInputItemBytes || 0
    );
    group.totalInputItemBytes += row.requestShape.totalInputItemBytes || 0;
  }
  if (row.usage) {
    group.usageRows += 1;
    group.inputTokens += row.usage.inputTokens || 0;
    group.outputTokens += row.usage.outputTokens || 0;
    group.totalTokens += row.usage.totalTokens || 0;
    group.cachedInputTokens += row.usage.cachedInputTokens || 0;
    group.reasoningOutputTokens += row.usage.reasoningOutputTokens || 0;
  }
});

rl.on('close', () => {
  const rows = Array.from(groups.values())
    .sort((left, right) => right.totalTokens - left.totalTokens || right.requests - left.requests)
    .map(group => ({
      ...group,
      requestMB: Number((group.requestBytes / 1_000_000).toFixed(2)),
      responseMB: Number((group.responseBytes / 1_000_000).toFixed(2)),
      avgInputItems:
        group.inputItemRows > 0 ? Number((group.inputItems / group.inputItemRows).toFixed(1)) : 0,
      totalInputItemMB: Number((group.totalInputItemBytes / 1_000_000).toFixed(2)),
    }));
  console.log(
    JSON.stringify(
      {
        sinceMinutes,
        groupBy,
        totalRows,
        groups: rows,
      },
      null,
      2
    )
  );
});
