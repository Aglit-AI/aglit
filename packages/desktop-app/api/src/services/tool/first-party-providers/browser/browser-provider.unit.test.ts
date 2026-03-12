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
      resolveSessionIdForAgent: jest.fn(() => undefined),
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

  it('keeps the active chat session for untargeted navigate inside a real conversation', async () => {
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
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'chat-session-123',
        windowId: 'browser-window-1',
      }),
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

    const context: ToolExecutionContext = {
      agentId: 'myra-personalization',
      sessionId: 'chat-session-123',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'navigate',
        url: 'https://www.yelp.com/search?find_desc=dumplings',
        openInBackground: false,
      },
      context
    );

    expect(browserService.generateSessionId).not.toHaveBeenCalled();
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'chat-session-123',
        agentId: 'myra-personalization',
      })
    );
    expect(browserSessionTool.execute).toHaveBeenCalledTimes(1);

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('chat-session-123');
    expect(executionContext.sessionId).toBe('chat-session-123');
    expect(context.sessionId).toBe('chat-session-123');

    resolveSpy.mockRestore();
  });

  it('starts a fresh browser session for a synthetic web-tool window inside a real conversation', async () => {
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
      generateSessionId: jest.fn(() => 'browser-session-chatgpt'),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'browser-session-chatgpt',
        windowId:
          'web-auto-custom-web-chatgpt-myra-personalization-chat-session-123--run-tool-abc123',
      }),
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

    const context: ToolExecutionContext = {
      agentId: 'myra-personalization',
      sessionId: 'chat-session-123',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'navigate',
        url: 'https://chatgpt.com/images',
        windowId:
          'web-auto-custom-web-chatgpt-myra-personalization-chat-session-123--run-tool-abc123',
        openInBackground: true,
        background: true,
        active: false,
      },
      context
    );

    expect(browserService.resolveSessionIdForAgent).toHaveBeenCalledWith(
      'myra-personalization',
      undefined,
      'web-auto-custom-web-chatgpt-myra-personalization-chat-session-123--run-tool-abc123'
    );
    expect(browserService.generateSessionId).toHaveBeenCalledTimes(1);
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'browser-session-chatgpt',
        windowId:
          'web-auto-custom-web-chatgpt-myra-personalization-chat-session-123--run-tool-abc123',
      })
    );

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('browser-session-chatgpt');
    expect(executionContext.sessionId).toBe('browser-session-chatgpt');
    expect(context.sessionId).toBe('browser-session-chatgpt');

    resolveSpy.mockRestore();
  });

  it('prefers the browser session already mapped to an explicit tab over the chat session', async () => {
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
      resolveSessionIdForAgent: jest.fn((_agentId, _requestedSessionId, windowId) =>
        windowId === '644937837' ? 'browser-session-chatgpt' : undefined
      ),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'browser-session-chatgpt',
        windowId: '644937837',
      }),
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

    const context: ToolExecutionContext = {
      agentId: 'myra-personalization',
      sessionId: 'chat-session-123',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        windowId: '644937837',
        tabId: 644937837,
        code: 'document.title',
      },
      context
    );

    expect(browserService.generateSessionId).not.toHaveBeenCalled();
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'browser-session-chatgpt',
        tabId: 644937837,
      })
    );

    const executedCalls =
      browserActionTool.execute.mock.calls.length > 0
        ? browserActionTool.execute.mock.calls
        : browserSessionTool.execute.mock.calls;
    const [toolArgs, executionContext] = executedCalls[0];
    expect(toolArgs.sessionId).toBe('browser-session-chatgpt');
    expect(toolArgs.tabId).toBe(644937837);
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('browser-session-chatgpt');
    expect(executionContext.tabId).toBe(644937837);
    expect(executionContext.windowId).toBeUndefined();
    expect(context.sessionId).toBe('browser-session-chatgpt');
    expect(context.tabId).toBe(644937837);
    expect(context.windowId).toBeUndefined();

    resolveSpy.mockRestore();
  });
});
