/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { container } from 'tsyringe';

import type { CallToolResult } from '@aglit-ai/types';

import { BrowserService } from '../../../core/browser/browser-automation-service';
import { BrowserProfileService } from '../../../profile/browser-profile-service';
import { SessionManager } from '../../../core/session-manager';
import { ChromeExtensionService } from '../../../core/browser/chrome-extension-service';
import { ToolExecutionContext } from '../../tool-provider-types';

jest.mock('mime', () => ({
  __esModule: true,
  default: {
    getType: () => 'application/octet-stream',
  },
}));

const globals = globalThis as unknown as {
  ReadableStream?: unknown;
  MessagePort?: unknown;
  MessageChannel?: unknown;
};
globals.ReadableStream ??= ReadableStream;
globals.MessagePort ??= MessagePort;
globals.MessageChannel ??= MessageChannel;

// BrowserProvider pulls in code paths that expect these globals at module evaluation time.
// Load it only after the polyfills are installed.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { BrowserProvider } = require('./browser-provider') as typeof import('./browser-provider');

function createFakeTool(id: string) {
  return {
    id,
    name: id,
    description: `${id} description`,
    displayName: id,
    shortDescription: id,
    categories: ['Browser'],
    providerId: 'system',
    inputSchema: { type: 'object' },
    validateArgs: jest.fn(),
    execute: jest.fn(
      async (
        args: Record<string, unknown>,
        context: ToolExecutionContext
      ): Promise<CallToolResult> => ({
        content: [],
        isError: false,
        _meta: {
          action: typeof args.action === 'string' ? args.action : undefined,
          streamId: typeof args.streamId === 'string' ? args.streamId : undefined,
          agentId: context.agentId,
          sessionId: context.sessionId,
        },
      })
    ),
  };
}

describe('BrowserProvider download progress', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-provider-download-test-'));

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows download progress checks with only a stream id', async () => {
    const browserSessionTool = createFakeTool('p1_browser');
    const browserActionTool = createFakeTool('p1_browser_action');
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation((token: unknown) => {
      const tokenName =
        typeof token === 'function' ? token.name : typeof token === 'string' ? token : '';
      if (tokenName === 'BrowserSessionTool') {
        return browserSessionTool;
      }
      if (tokenName === 'BrowserActionTool') {
        return browserActionTool;
      }
      if (tokenName === 'WindowManagementService') {
        return {
          getWindowIdentity: jest.fn().mockResolvedValue(null),
        };
      }
      if (tokenName === 'AgentManagementService') {
        return {
          getAgent: jest.fn().mockResolvedValue(null),
        };
      }
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-generated'),
      getSessionInfo: jest.fn(() => null),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: 'browser-generated' }),
      triggerBackgroundCapture: jest.fn(),
    } as unknown as BrowserService;
    const browserProfileService = {
      getDefaultProfileId: jest.fn().mockResolvedValue(undefined),
      registerResource: jest.fn(),
    } as unknown as BrowserProfileService;
    const sessionManager = {
      getSessionPath: jest.fn(() => tempRoot),
    } as unknown as SessionManager;
    const chromeExtensionService = {
      startActionRecording: jest.fn(),
      stopActionRecording: jest.fn(),
    } as unknown as ChromeExtensionService;

    const provider = new BrowserProvider(
      browserService,
      browserProfileService,
      sessionManager,
      chromeExtensionService
    );

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'check_download_progress',
        streamId: 'download-file-abc123',
      },
      {
        id: 'exec-download-progress',
        agentId: 'root-agent',
        sessionId: 'chat-session-123',
      }
    );

    expect(result.isError).toBe(false);
    expect(browserSessionTool.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'check_download_progress',
        streamId: 'download-file-abc123',
      }),
      expect.objectContaining({
        id: 'exec-download-progress',
        agentId: 'root-agent',
        sessionId: 'chat-session-123',
      })
    );
    expect(browserActionTool.execute).not.toHaveBeenCalled();

    resolveSpy.mockRestore();
  });
});
