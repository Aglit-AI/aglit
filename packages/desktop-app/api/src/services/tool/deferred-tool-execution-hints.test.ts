import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  buildDeferredToolExecutionRecoveryHint,
  findDeferredToolExecutionHints,
  stampDeferredToolSoftTimeout,
  stampDeferredToolResultViewed,
} from './deferred-tool-execution-hints';

describe('deferred tool execution hints', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-deferred-tools-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('stamps a soft-timed tool-use record and returns a wait hint while executing', async () => {
    const sessionPath = path.join(tmpRoot, 'agents', 'agent-1', 'sessions', 'session-1');
    const toolUseDir = path.join(sessionPath, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    const toolExecutionId = '11111111-1111-4111-8111-111111111111';
    const toolUseFilePath = path.join(toolUseDir, `2026-05-27T00-00-00Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      toolUseFilePath,
      JSON.stringify(
        {
          request: { toolName: 'p1_browser', arguments: { action: 'navigate' } },
          response: null,
          isError: false,
          metadata: { isExecuting: true, displayName: 'Browser' },
        },
        null,
        2
      )
    );

    await stampDeferredToolSoftTimeout({
      toolUseFilePath,
      toolExecutionId,
      timeoutMs: 10000,
      softTimeoutAt: '2026-05-27T00:00:10.000Z',
    });

    const summary = await findDeferredToolExecutionHints(sessionPath);
    expect(summary.executing).toHaveLength(1);
    expect(summary.executing[0]?.toolExecutionId).toBe(toolExecutionId);

    const hint = buildDeferredToolExecutionRecoveryHint(summary);
    expect(hint).toContain('DEFERRED TOOL STILL RUNNING');
    expect(hint).toContain(toolExecutionId);
    expect(hint).toContain('p1_system action="wait"');
  });

  it('preserves the deferred stamp after completion and returns a view_tool_result hint', async () => {
    const sessionPath = path.join(tmpRoot, 'agents', 'agent-1', 'sessions', 'session-2');
    const toolUseDir = path.join(sessionPath, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    const toolExecutionId = '22222222-2222-4222-8222-222222222222';
    fs.writeFileSync(
      path.join(toolUseDir, `2026-05-27T00-00-00Z_${toolExecutionId}.json`),
      JSON.stringify(
        {
          request: { toolName: 'p1_browser', arguments: { action: 'navigate' } },
          response: { content: [{ type: 'text', text: 'Loaded page' }], isError: false },
          isError: false,
          metadata: {
            isExecuting: false,
            status: 'completed',
            deferredSoftTimeout: true,
            toolExecutionId,
            completedAt: '2026-05-27T00:00:12.000Z',
          },
        },
        null,
        2
      )
    );

    const summary = await findDeferredToolExecutionHints(sessionPath);
    expect(summary.completed).toHaveLength(1);

    const hint = buildDeferredToolExecutionRecoveryHint(summary);
    expect(hint).toContain('DEFERRED TOOL RESULT READY');
    expect(hint).toContain('view_tool_result');
    expect(hint).toContain(toolExecutionId);
  });
  it.each([false, true])('removes a viewed final result from recovery hints (error=%s)', async isError => {
    const sessionPath = path.join(tmpRoot, 'session');
    const dir = path.join(sessionPath, 'tool-use');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '2026-09-07T00-00-00Z_33333333-3333-4333-8333-333333333333.json');
    const response = { content: [{ type: 'text', text: 'Original proof and result' }], isError };
    fs.writeFileSync(file, JSON.stringify({
      request: { toolName: 'p1_browser' }, response, isError,
      metadata: { deferredSoftTimeout: true, isExecuting: true },
    }));
    await stampDeferredToolResultViewed(file);
    expect((await findDeferredToolExecutionHints(sessionPath)).executing).toHaveLength(1);
    const record = JSON.parse(fs.readFileSync(file, 'utf-8'));
    record.metadata.isExecuting = false;
    fs.writeFileSync(file, JSON.stringify(record));
    expect((await findDeferredToolExecutionHints(sessionPath))[isError ? 'failed' : 'completed']).toHaveLength(1);
    await stampDeferredToolResultViewed(file);
    expect(await findDeferredToolExecutionHints(sessionPath)).toEqual({
      executing: [], completed: [], failed: [],
    });
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).response).toEqual(response);
  });

});
