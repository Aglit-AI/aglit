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

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

// BrowserProvider pulls in code paths that expect these globals at module evaluation time.
// Load it only after the polyfills are installed.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { BrowserProvider } = require('./browser-provider') as typeof import('./browser-provider');

type FakeTool = {
  id: string;
  name: string;
  description: string;
  displayName: string;
  shortDescription: string;
  categories: string[];
  providerId: string;
  inputSchema: Record<string, unknown>;
  validateArgs: jest.Mock<void, [Record<string, unknown>]>;
  execute: jest.Mock<Promise<CallToolResult>, [Record<string, unknown>, ToolExecutionContext]>;
};

const createFakeTool = (id: string): FakeTool => ({
  id,
  name: id,
  description: `${id} description`,
  displayName: id,
  shortDescription: id,
  categories: ['Browser'],
  providerId: 'system',
  inputSchema: { type: 'object' },
  validateArgs: jest.fn(),
  execute: jest.fn(async (args: Record<string, unknown>) => ({
    content: [],
    isError: false,
    _meta: {
      action: String(args.action ?? ''),
      windowId: args.windowId,
      sessionId: args.sessionId,
      url: args.url,
    },
  })),
});

describe('BrowserProvider untargeted navigate session handling', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-provider-test-'));

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not inherit the hidden conversation browser target for untargeted navigate', async () => {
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
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      ensureSessionForAgent: jest.fn(),
      getSession: jest.fn(() => undefined),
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

    (provider as any).defaultBrowserIds.set('root-agent::hidden', '1528224591');

    const context: ToolExecutionContext = {
      agentId: 'root-agent',
      sessionId: 'hidden',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'navigate',
        url: 'https://www.doordash.com/',
        openInBackground: true,
        background: true,
        active: false,
      },
      context
    );

    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserService.generateSessionId).toHaveBeenCalledTimes(1);
    expect(browserSessionTool.execute).toHaveBeenCalledTimes(1);

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('session-fresh');
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('session-fresh');
    expect(executionContext.windowId).toBeUndefined();
    expect(context.sessionId).toBe('session-fresh');
    expect(context.windowId).toBeUndefined();
    expect((provider as any).defaultBrowserIds.get('root-agent::hidden')).toBe('1528224591');

    resolveSpy.mockRestore();
  });
});
