/// <reference types="jest" />

import { createTerminalSessionsRouter } from './terminal-sessions-router';

describe('terminal-sessions-router', () => {
  it('treats mode=oneshot as a transient terminal command', async () => {
    const terminalService = {
      generateSessionId: jest.fn(() => 'terminal-session-test'),
      getOrCreateSession: jest.fn(async (_sessionId, options, agentId) => ({
        sessionId: 'terminal-session-test',
        windowId: options.windowId,
        agentId,
        workingDirectory: options.workingDirectory,
      })),
      executeCommandInSession: jest.fn(async () => ({
        success: true,
        output: 'ok',
        exitCode: 0,
      })),
      getSessionStats: jest.fn(() => ({
        sessionId: 'terminal-session-test',
        isActive: false,
      })),
    };

    const router = createTerminalSessionsRouter(
      { terminalService: terminalService as any },
      { mode: 'rest', prefix: 'terminal/sessions', vmProxyDefault: false }
    );
    const postLayer = (router as any).stack.find(
      (layer: any) => layer.route?.path === '/' && layer.route?.methods?.post
    );
    const postHandler = postLayer?.route?.stack?.[0]?.handle;
    expect(typeof postHandler).toBe('function');

    const req = {
      body: {
        command: 'printf ok',
        cwd: '/tmp',
        mode: 'oneshot',
        agentId: 'root-agent',
      },
      headers: {},
      method: 'POST',
    };
    const res = {
      headersSent: false,
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await postHandler(req, res);

    expect(res.status).toHaveBeenCalledWith(201);

    const createOptions = terminalService.getOrCreateSession.mock.calls[0]?.[1];
    const executeOptions = terminalService.executeCommandInSession.mock.calls[0]?.[2];

    expect(createOptions).toEqual(
      expect.objectContaining({
        skipInteractivePty: true,
        closeOnCommandComplete: true,
      })
    );
    expect(executeOptions).toBe(createOptions);
  });
});
