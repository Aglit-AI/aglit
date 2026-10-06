import fs = require('fs');
import { formatLoggingArgs, runWithLoggingContext } from '../../../../../utils/logging-context';

jest.mock('../../base-tool', () => ({
  BaseTool: class {
    createSuccessResult(data: unknown) {
      return { data };
    }
    createErrorResult(error: string) {
      return { error };
    }
  },
}));

import { ViewAppLogsTool } from './view-app-logs-tool';

describe('app log context filters', () => {
  afterEach(() => jest.restoreAllMocks());

  const line = (taskId: string, level = 'ERROR') =>
    runWithLoggingContext(
      { taskId, agentId: 'agent-a', userId: 'user-a', sessionId: 'session-a' },
      () => `[2026-10-06 10:00:00.000] [${level}] ${formatLoggingArgs(['request failed'])[0]}`
    );

  it('filters emitted log entries before limiting, with exact AND and level/search filters', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest
      .spyOn(fs, 'readFileSync')
      .mockReturnValue(
        [
          line('task-10'),
          line('task-1'),
          line('task-1', 'INFO'),
          'request failed taskId=task-1',
        ].join('\n')
      );
    const result = (await new ViewAppLogsTool().execute({
      task_id: 'task-1',
      agent_id: 'agent-a',
      user_id: 'user-a',
      session_id: 'session-a',
      level: 'error',
      search: 'failed',
      lines: 1,
    })) as any;
    expect(result.data.returnedLines).toBe(1);
    expect(result.data.totalLines).toBe(1);
    expect(result.data.logs[0]).toMatchObject({
      taskId: 'task-1',
      agentId: 'agent-a',
      userId: 'user-a',
      sessionId: 'session-a',
      level: 'error',
    });
    expect(result.data.rawText).toContain('request failed');
    const missing = (await new ViewAppLogsTool().execute({
      task_id: 'task-1',
      user_id: 'other',
    })) as any;
    expect(missing.data.returnedLines).toBe(0);
  });

  it('supports ISO and old MCP session prefixes while leaving unfiltered legacy logs readable', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest
      .spyOn(fs, 'readFileSync')
      .mockReturnValue(
        [
          `2026-10-06T10:00:00.000Z error: ${runWithLoggingContext({ taskId: 'task' }, () => formatLoggingArgs(['failure'])[0])}`,
          '[Session: old-session] old failure',
          'plain legacy message',
        ].join('\n')
      );
    const tool = new ViewAppLogsTool();
    expect(((await tool.execute({ task_id: 'task' })) as any).data.returnedLines).toBe(1);
    expect(((await tool.execute({ session_id: 'old-session' })) as any).data.returnedLines).toBe(1);
    expect(((await tool.execute({})) as any).data.returnedLines).toBe(3);
  });
});
