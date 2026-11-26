#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const { values } = parseArgs({ options: {
  employee: { type: 'string' },
  environment: { type: 'string', default: 'staging' },
  model: { type: 'string', multiple: true, default: [] },
  run: { type: 'boolean' },
  timeout: { type: 'string', default: '120' },
} });

const timeout = Number(values.timeout);
if (!values.employee || !/^[a-zA-Z0-9_-]+$/.test(values.employee) ||
    !['dev', 'staging'].includes(values.environment) || !Number.isInteger(timeout) || timeout < 1 || timeout > 300) {
  console.error('Run on the target employee device: node scripts/diagnostics/probe-published-models.cjs --employee ID [--environment staging|dev] [--model ID] [--timeout SECONDS] [--run]');
  process.exit(2);
}

const cli = `aglit-${values.environment}`;
function safeError(value) {
  return String(value ?? '')
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/(["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization)["']?\s*[:=]\s*)["']?[^\s,;"']+/gi, '$1[redacted]')
    .replace(/\b(?:sk-(?:ant-)?|ghp_|xai-)[a-z0-9_-]{12,}/gi, '[redacted]');
}

function invoke(args, timeoutMs = 90_000) {
  const result = spawnSync(cli, args, {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, AGLIT_CLI_CHAT_LOCAL_ONLY: '1', NO_COLOR: '1' },
  });
  let data;
  try { data = JSON.parse(result.stdout); } catch { data = null; }
  return {
    data,
    status: result.status,
    error: result.error?.message ?? data?.error?.message ?? data?.error ?? result.stderr?.trim(),
  };
}

const target = ['--employee', values.employee, '--json'];
const ownership = invoke(['chats', 'list', ...target, '--limit', '1']);
if (ownership.status !== 0 || !ownership.data) {
  console.error('Run the diagnostic on the device that owns the requested employee. The local chat ownership check did not pass.');
  process.exit(2);
}
const runtime = invoke(['status', '--json']);
const inventory = invoke(['models', 'list', '--json']);
if (inventory.status !== 0 || !Array.isArray(inventory.data?.connections)) {
  console.error(safeError(inventory.error || 'The local model inventory did not return connections.'));
  process.exit(2);
}

const candidates = new Map();
for (const connection of inventory.data.connections) {
  for (const entry of connection.models ?? []) {
    const model = typeof entry === 'string' ? entry : entry.id;
    if (!model || (values.model.length && !values.model.includes(model))) continue;
    if (!candidates.has(model)) candidates.set(model, []);
    candidates.get(model).push({
      id: connection.id,
      routingId: connection.routing_connection_id ?? connection.id,
      provider: entry.provider ?? null,
      available: connection.available ?? null,
    });
  }
}

if (!candidates.size) {
  console.error('No matching published models on this device.');
  process.exit(2);
}

// One row per model: model x candidate connections x reply-or-error. A listed model
// that does not answer must be fixed or removed from the catalog.
const failed = [];
for (const [model, connections] of candidates) {
  const row = {
    employee: values.employee, environment: values.environment, version: runtime.data?.version ?? null,
    model, candidateConnections: connections, routedConnection: null,
  };
  if (!values.run) {
    console.log(JSON.stringify({ ...row, result: 'not_run' }));
    continue;
  }

  const expected = `OK_${model}`;
  const send = invoke(['chats', 'send', ...target, '--model', model, '--message', `Reply with exactly ${expected} and nothing else`]);
  const chatId = send.data?.sessionId ?? send.data?.session_id ?? send.data?.chatId;
  if (send.status !== 0 || typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(chatId)) {
    const error = safeError(send.error || 'No chat ID returned; inspect the request before retrying.');
    console.log(JSON.stringify({ ...row, result: 'send_error', error }));
    failed.push(`${model}: ${error}`);
    process.exitCode = 1;
    continue;
  }

  const wait = invoke(['chats', 'wait', chatId, ...target, '--timeout', String(timeout)], (timeout + 20) * 1000);
  const chat = invoke(['chats', 'get', chatId, ...target, '--last', '1']);
  const reply = chat.data?.messages?.[0]?.content;
  const executionStatus = chat.data?.executionStatus ?? wait.data?.executionStatus ?? null;
  const routedConnection = chat.data?.routingConnectionId ?? chat.data?.routing_connection_id ?? null;
  const routedProvider = chat.data?.executionProvider ?? null;
  const routedModel = chat.data?.executionModel ?? null;
  const exactReply = wait.status === 0 && chat.status === 0 && typeof reply === 'string' && reply.trim() === expected;
  const routeReported = Boolean(routedProvider && routedConnection);
  const routeMatches = routeReported && connections.some(connection =>
    (connection.routingId === routedConnection || connection.id === routedConnection) &&
    connection.provider === routedProvider && connection.available === true);
  const confirmed = routedModel === model && routeMatches;
  const wrongRoute = Boolean(routedModel && routedModel !== model) || (routeReported && !routeMatches);
  const result = !exactReply ? 'turn_error' : wrongRoute ? 'wrong_route' : confirmed ? 'ok' : 'reply_unverified';
  const error = exactReply ? null : safeError(chat.data?.lastError ?? (reply || chat.error || wait.error || 'No assistant reply'));
  console.log(JSON.stringify({ ...row, routedConnection, routedProvider, routedModel, chatId, executionStatus, result, error }));
  // The reply proves the model ran; reply_unverified only means this build does not report the route.
  if (result !== 'ok' && result !== 'reply_unverified') {
    failed.push(`${model}: ${result}${error ? ' - ' + error : ''}`);
    process.exitCode = 1;
  }
}
if (values.run) {
  console.error(failed.length
    ? `${failed.length} of ${candidates.size} listed models did not run:\n  ${failed.join('\n  ')}`
    : `All ${candidates.size} listed models replied.`);
}
