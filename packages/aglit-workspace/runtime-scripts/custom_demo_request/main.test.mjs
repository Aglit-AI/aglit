import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getAuthenticatedEmail, submitInquiry } from './main.mjs';

test('reads only the signed-in demo chat email', () => {
  const userDataPath = mkdtempSync(path.join(os.tmpdir(), 'aglit-demo-inquiry-'));
  try {
    const sessionDir = path.join(userDataPath, 'agents', 'aglit-milly-agent', 'sessions', 'session-1');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(sessionDir, 'session-config.json'), JSON.stringify({ remoteAuth: { userEmail: 'Customer@Example.com' } }));
    assert.equal(getAuthenticatedEmail({ userDataPath, agentId: 'aglit-milly-agent', sessionId: 'session-1' }), 'customer@example.com');
    assert.throws(() => getAuthenticatedEmail({ userDataPath, agentId: 'aglit-mike-agent', sessionId: 'session-1' }), /only available/);
    assert.throws(() => getAuthenticatedEmail({ userDataPath, agentId: 'aglit-milly-agent', sessionId: '../other' }), /authenticated demo chat/);
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('submits summary through the hire request endpoint without invented fields', async () => {
  let submitted;
  const result = await submitInquiry({
    requestSummary: '  Automate invoice review  ',
    email: 'customer@example.com',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://console.aglit.ai/api/demo-requests');
      submitted = JSON.parse(options.body);
      return { ok: true, json: async () => ({ email: 'customer@example.com', requestType: 'hire_employee', requestedAt: '2026-09-29T12:00:00.000Z' }) };
    },
  });
  assert.deepEqual(submitted, { email: 'customer@example.com', requestType: 'hire_employee', workflowDescription: 'Automate invoice review' });
  assert.equal(result.success, true);
  assert.equal(result.summary, 'Automate invoice review');
});

test('rejects empty summaries before a network request', async () => {
  await assert.rejects(submitInquiry({ requestSummary: ' ', email: 'customer@example.com', fetchImpl: () => { throw new Error('should not call'); } }), /request_summary/);
});
