const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, 'task-execution-service.ts'), 'utf8');
function extractFunctions(first, next) {
  const start = source.indexOf(`function ${first}(`);
  const end = source.indexOf(`function ${next}(`, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

const { getProviderLimitMessage, getNonzeroToolExitMessage, getToolRuntimeFailureMessage } = new Function(
  'isRecord',
  stripTypeScriptTypes(
    extractFunctions('isToolError', 'isTaskSchedulingDisabled') +
    extractFunctions('collectToolResultText', 'getSessionIdFromToolResult')
  ) + '\nreturn { getProviderLimitMessage, getNonzeroToolExitMessage, getToolRuntimeFailureMessage };'
)(value => value !== null && typeof value === 'object' && !Array.isArray(value));

test('a successful send_message does not classify its echoed kickoff as an error', () => {
  const message = '429 rate-limit\nExited with code: 1\nProcess killed by SIGKILL';
  const result = {
    isError: false,
    content: [{ type: 'text', text: message }],
    _meta: { result: { success: true, message } },
  };

  assert.equal(getProviderLimitMessage(result), null);
  assert.equal(getNonzeroToolExitMessage(result), null);
  assert.equal(getToolRuntimeFailureMessage(result), null);
});

test('structured provider limits and genuine textual 429 errors remain classified', () => {
  assert.equal(getProviderLimitMessage({ error: { status: 429 } }), 'Provider rate limit reached');
  assert.equal(getProviderLimitMessage({ error: { code: 'rate_limit_exceeded' } }), 'Provider rate limit reached');
  assert.equal(getProviderLimitMessage({ error: { code: 'insufficient_quota' } }), 'Provider quota or rate limit reached');
  assert.equal(
    getProviderLimitMessage({ isError: true, content: [{ type: 'text', text: 'HTTP 429' }] }),
    'Provider rate limit reached'
  );
});

test('structured process exit and runtime termination still fail the task', () => {
  assert.equal(getNonzeroToolExitMessage({ exitCode: 1 }), 'Exited with code: 1');
  assert.equal(getToolRuntimeFailureMessage({ signal: 'SIGKILL' }), 'Tool process terminated by signal SIGKILL');
});
