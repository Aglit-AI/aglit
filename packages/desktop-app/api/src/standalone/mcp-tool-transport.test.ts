import { LocalSdkHttpResponseError } from '@aglit-ai/sdk';
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeWithMcpTransportDeadline, resolveMcpTransportDeadline } from './mcp-tool-transport';

test('ordinary continuation and health calls have a response deadline; approvals and explicit waits do not', () => {
  for (const [tool, action] of [
    ['p1_task', 'continue'],
    ['p1_task', 'run'],
    ['p1_system', 'computer_metrics'],
  ]) {
    assert.equal(resolveMcpTransportDeadline(tool, { action }, false), 60_000);
  }
  for (const action of ['wait', 'request_clarification', 'respond_to_user', 'request_user_input']) {
    assert.equal(resolveMcpTransportDeadline('p1_system', { action }, false), undefined);
  }
  for (const args of [
    { x_aglit_ai_risk_score: 80 },
    { x_aglit_ai_approval_request: 'User approval' },
    { x_aglit_approval_request: 'User approval' },
  ]) {
    assert.equal(resolveMcpTransportDeadline('p1_browser', args, false), undefined);
  }
  assert.equal(resolveMcpTransportDeadline('p1_browser', {}, true), undefined);
  assert.equal(resolveMcpTransportDeadline('p1_task', {}, false, NaN), 60_000);
});

test('deadline aborts the actual request exactly once and retains recovery identity', async () => {
  let calls = 0;
  let signal!: AbortSignal;
  await assert.rejects(
    executeWithMcpTransportDeadline(
      s => {
        calls += 1;
        signal = s;
        return new Promise<never>((_, reject) =>
          s.addEventListener('abort', () => reject(s.reason), { once: true })
        );
      },
      10,
      'original-execution'
    ),
    /Outcome unknown.*original-execution.*before retrying/
  );
  assert.equal(calls, 1);
  assert.equal(signal.aborted, true);
});

test('deferred receipts return immediately and an approval wait can finish normally', async () => {
  const receipt = { status: 'pending', toolExecutionId: 'original-execution' };
  assert.equal(
    await executeWithMcpTransportDeadline(async () => receipt, 10, 'original-execution'),
    receipt
  );
  let complete!: () => void;
  let signal!: AbortSignal;
  const pending = executeWithMcpTransportDeadline(
    s => {
      signal = s;
      return new Promise<void>(resolve => {
        complete = resolve;
      });
    },
    undefined,
    'approval-execution'
  );
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(signal.aborted, false);
  complete();
  await pending;
});

test('connection resets and gateway failures preserve the receipt without replaying a mutation', async () => {
  const reset = new TypeError('fetch failed', {
    cause: Object.assign(new Error('peer disconnected'), { code: 'ECONNRESET' }),
  });
  for (const error of [reset, new LocalSdkHttpResponseError(504, 'gateway lost the response')]) {
    let calls = 0;
    await assert.rejects(
      executeWithMcpTransportDeadline(
        async () => {
          calls += 1;
          throw error;
        },
        10,
        'original-mutation'
      ),
      /Outcome unknown.*original-mutation.*before retrying/
    );
    assert.equal(calls, 1);
  }
});

test('definitive validation and authentication failures stay unchanged', async () => {
  for (const error of [
    new Error('invalid task ID'),
    new LocalSdkHttpResponseError(403, 'forbidden'),
  ]) {
    await assert.rejects(
      executeWithMcpTransportDeadline(
        async () => {
          throw error;
        },
        10,
        'rejected'
      ),
      thrown => thrown === error
    );
  }
});

test('cyclic error causes terminate diagnosis and preserve the original error', async () => {
  const first = Object.assign(new Error('first'), { cause: undefined as unknown });
  const second = Object.assign(new Error('second'), { cause: first });
  first.cause = second;
  await assert.rejects(
    executeWithMcpTransportDeadline(
      async () => {
        throw first;
      },
      10,
      'cyclic'
    ),
    thrown => thrown === first
  );
});
