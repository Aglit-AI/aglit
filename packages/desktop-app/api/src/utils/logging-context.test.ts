import {
  formatLoggingArgs,
  getLoggingContext,
  getSessionIdFromContext,
  runWithLoggingContext,
  runWithSessionId,
} from './logging-context';
import { matchesLogContext, parseLogContext } from './log-entry-context';
import * as logger from './logger';

describe('logging context', () => {
  afterEach(() => jest.restoreAllMocks());

  it('isolates interleaved async requests and restores nested context', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const first = runWithLoggingContext(
      { taskId: 'task-a', agentId: 'agent-a', userId: 'user-a' },
      async () => {
        await gate;
        expect(getLoggingContext()).toEqual({
          taskId: 'task-a',
          agentId: 'agent-a',
          userId: 'user-a',
        });
        runWithSessionId('child', () => {
          expect(getSessionIdFromContext()).toBe('child');
          expect(getLoggingContext().taskId).toBe('task-a');
        });
        expect(getSessionIdFromContext()).toBeUndefined();
      }
    );
    await runWithLoggingContext({ taskId: 'task-b' }, async () => {
      await Promise.resolve();
      expect(getLoggingContext()).toEqual({ taskId: 'task-b' });
      release();
    });
    await first;
    expect(getLoggingContext()).toEqual({});
  });

  it('round trips IDs, preserves console arguments, and adds context only once', () => {
    const details = { count: 2 };
    const args = ['message %s', details];
    expect(formatLoggingArgs(args)).toBe(args);
    runWithLoggingContext(
      {
        sessionId: 'session',
        taskId: 'AGLI-2712',
        agentId: 'agent',
        userId: 'user"}]',
      },
      () => {
        const formatted = formatLoggingArgs(args);
        expect(formatted[1]).toBe(details);
        expect(parseLogContext(formatted[0] as string)).toEqual(getLoggingContext());
        expect(formatLoggingArgs(formatted)).toBe(formatted);
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        logger.error(...args);
        expect(spy).toHaveBeenCalledWith(...formatted);
      }
    );
  });

  it('rejects line injection and lets execution boundaries clear inherited IDs', () => {
    runWithLoggingContext({ taskId: 'parent', userId: 'parent-user' }, () => {
      runWithLoggingContext({ taskId: '', userId: 'user\nforged' }, () => {
        expect(getLoggingContext()).toEqual({});
      });
      expect(getLoggingContext().taskId).toBe('parent');
    });
  });

  it('adds context to direct console capture without duplicating shared logger prefixes', () => {
    const methods = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      debug: console.debug,
      error: console.error,
    };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      require('./console-log-filter');
      runWithLoggingContext({ taskId: 'task' }, () => {
        console.error('direct error');
        logger.error('shared error');
      });
      expect(spy).toHaveBeenCalledWith('[Context: {"taskId":"task"}] direct error');
      expect(spy).toHaveBeenCalledWith('[Context: {"taskId":"task"}] shared error');
    } finally {
      Object.assign(console, methods);
    }
  });

  it('sends context as Datadog attributes while allowing explicit per-entry context', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      AGLIT_DATADOG_FORCE_ENABLE: '1',
      AGLIT_DATADOG_LOGS_ENABLED: '1',
      AGLIT_DATADOG_API_KEY: 'test-only-placeholder',
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const { getDatadogLogsClient } = require('../services/core/datadog-logs');
    await runWithLoggingContext({ taskId: 'task', userId: 'user' }, () =>
      getDatadogLogsClient().send([
        {
          message: 'failure',
          attributes: { agentId: 'agent', taskId: 'explicit-task' },
        },
      ])
    );
    expect(JSON.parse(fetchSpy.mock.calls[0][1]!.body as string)[0]).toMatchObject({
      taskId: 'explicit-task',
      userId: 'user',
      agentId: 'agent',
      message: 'failure',
    });
  });

  it('matches exact IDs with AND semantics, excluding unscoped and prose-only logs', () => {
    const context = { taskId: 'task-10', agentId: 'agent', userId: 'user' };
    expect(matchesLogContext(context, { taskId: 'task-1' })).toBe(false);
    expect(matchesLogContext(context, { taskId: 'task-10', agentId: 'agent' })).toBe(true);
    expect(matchesLogContext(context, { taskId: 'task-10', userId: 'other' })).toBe(false);
    expect(matchesLogContext({}, { taskId: 'task-10' })).toBe(false);
    expect(parseLogContext('message mentions taskId=task-10')).toEqual({});
    expect(parseLogContext('message [Context: {"taskId":"task-10"}]')).toEqual({});
    expect(parseLogContext('message] [Context: {"taskId":"task-10"}]')).toEqual({});
    expect(parseLogContext('[Context: {invalid}] message')).toEqual({});
    expect(parseLogContext('[Session: old-session] message')).toEqual({
      sessionId: 'old-session',
    });
  });
});
