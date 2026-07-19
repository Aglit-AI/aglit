import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  executeToolWithPersistedResultRecovery,
  type McpToolExecutionResponse,
} from './mcp-stdio-persisted-result';

test('returns a persisted completion without replaying a stranded tool request', async () => {
  const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-persisted-result-'));
  const toolUseDir = path.join(sessionPath, 'tool-use');
  const toolExecutionId = 'tool-execution-once';
  const expectedResult = {
    content: [{ type: 'text', text: 'persisted browser result' }],
  };
  let executionCount = 0;

  try {
    const result = await executeToolWithPersistedResultRecovery({
      executeOnce: async () => {
        executionCount += 1;
        setTimeout(() => {
          fs.mkdirSync(toolUseDir, { recursive: true });
          fs.writeFileSync(
            path.join(toolUseDir, `2026-07-17T10-15-04Z_${toolExecutionId}.json`),
            JSON.stringify({
              request: { toolName: 'p1_browser', arguments: { action: 'view' } },
              response: expectedResult,
              isError: false,
              metadata: { isExecuting: false, status: 'completed' },
            })
          );
        }, 25);
        return new Promise<{ data: McpToolExecutionResponse }>(() => undefined);
      },
      sessionPath,
      toolExecutionId,
      timeoutMs: 1_000,
      pollIntervalMs: 10,
    });

    assert.equal(executionCount, 1);
    assert.deepEqual(result, { result: expectedResult });
  } finally {
    fs.rmSync(sessionPath, { recursive: true, force: true });
  }
});

test('recovers a persisted completion after the transport rejects without replaying', async () => {
  const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-persisted-result-'));
  const toolUseDir = path.join(sessionPath, 'tool-use');
  const toolExecutionId = 'tool-execution-transport-rejected';
  const expectedResult = {
    content: [{ type: 'text', text: 'persisted result after transport rejection' }],
  };
  let executionCount = 0;

  try {
    const result = await executeToolWithPersistedResultRecovery({
      executeOnce: async () => {
        executionCount += 1;
        setTimeout(() => {
          fs.mkdirSync(toolUseDir, { recursive: true });
          fs.writeFileSync(
            path.join(toolUseDir, `2026-07-19T10-32-00Z_${toolExecutionId}.json`),
            JSON.stringify({
              response: expectedResult,
              metadata: { isExecuting: false, status: 'completed' },
            })
          );
        }, 25);
        throw new Error('SDK connection closed after dispatch');
      },
      sessionPath,
      toolExecutionId,
      timeoutMs: 1_000,
      pollIntervalMs: 10,
      transportFailureGraceMs: 250,
    });

    assert.equal(executionCount, 1);
    assert.deepEqual(result, { result: expectedResult });
  } finally {
    fs.rmSync(sessionPath, { recursive: true, force: true });
  }
});

test('preserves the transport error when no persisted completion appears', async () => {
  const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-persisted-result-'));
  let executionCount = 0;

  try {
    await assert.rejects(
      executeToolWithPersistedResultRecovery({
        executeOnce: async () => {
          executionCount += 1;
          throw new Error('SDK rejected before completion');
        },
        sessionPath,
        toolExecutionId: 'tool-execution-no-persisted-result',
        timeoutMs: 1_000,
        pollIntervalMs: 10,
        transportFailureGraceMs: 25,
      }),
      /SDK rejected before completion/
    );
    assert.equal(executionCount, 1);
  } finally {
    fs.rmSync(sessionPath, { recursive: true, force: true });
  }
});
