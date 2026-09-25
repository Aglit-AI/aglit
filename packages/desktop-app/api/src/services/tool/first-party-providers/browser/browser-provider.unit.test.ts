/// <reference types="jest" />
import 'reflect-metadata';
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

describe('BrowserProvider action recording target resolution', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createProvider = (overrides?: {
    browserService?: Partial<BrowserService>;
    chromeExtensionService?: Partial<ChromeExtensionService>;
  }) => {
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
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      getSessionInfo: jest.fn(() => null),
      getSessionForAgent: jest.fn(() => undefined),
      getSession: jest.fn(() => undefined),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      generateBrowserId: jest.fn(() => 'generated-browser-window'),
      ...(overrides?.browserService ?? {}),
    } as unknown as BrowserService;

    const browserProfileService = {
      getDefaultProfileId: jest.fn().mockResolvedValue(undefined),
      registerResource: jest.fn(),
    } as unknown as BrowserProfileService;

    const sessionManager = {
      getSessionPath: jest.fn(() => os.tmpdir()),
    } as unknown as SessionManager;

    const chromeExtensionService = {
      startActionRecording: jest.fn().mockResolvedValue({
        success: true,
        recordingId: 'recording-1',
        recordingName: 'recording-1',
        startedAt: '2026-04-16T19:09:33.107Z',
        trackedTabIds: [],
      }),
      stopActionRecording: jest.fn(),
      ...(overrides?.chromeExtensionService ?? {}),
    } as unknown as ChromeExtensionService;

    return {
      provider: new BrowserProvider(
        browserService,
        browserProfileService,
        sessionManager,
        chromeExtensionService
      ),
      browserService,
      chromeExtensionService,
      resolveSpy,
    };
  };

  it('uses context.tabId when starting browser action recording without an explicit tab', async () => {
    const { provider, chromeExtensionService, resolveSpy } = createProvider();

    await provider.callTool(
      'p1_browser',
      {
        action: 'start_recording_actions',
      },
      {
        agentId: 'root-agent',
        sessionId: 'session-1',
        tabId: 944913821,
        windowId: '944913389',
      }
    );

    expect(chromeExtensionService.startActionRecording).toHaveBeenCalledWith({
      tabId: 944913821,
      recordingName: undefined,
      maxEvents: undefined,
    });

    resolveSpy.mockRestore();
  });

  it('uses the tracked extension session tab when the caller only has session/window context', async () => {
    const getExtensionSession = jest.fn((sessionId: string) =>
      sessionId === 'session-ext' ? { sessionId, tabId: 944913821, windowId: '944913389' } : null
    );
    const { provider, browserService, chromeExtensionService, resolveSpy } = createProvider({
      browserService: {
        resolveSessionIdForAgent: jest.fn(() => 'session-ext'),
        getSessionForAgent: jest.fn(() => ({ sessionId: 'session-ext' })),
        getExtensionSession,
      } as Partial<BrowserService>,
    });

    await provider.callTool(
      'p1_browser',
      {
        action: 'start_recording_actions',
        windowId: 'ext-rl-fix-20260416',
      },
      {
        agentId: 'root-agent',
        sessionId: 'rl-fix-20260416',
        windowId: 'ext-rl-fix-20260416',
      }
    );

    expect((browserService as any).resolveSessionIdForAgent).toHaveBeenCalled();
    expect(getExtensionSession).toHaveBeenCalledWith('session-ext');
    expect(chromeExtensionService.startActionRecording).toHaveBeenCalledWith({
      tabId: 944913821,
      recordingName: undefined,
      maxEvents: undefined,
    });

    resolveSpy.mockRestore();
  });

  it('keeps open and continued tab ownership on the authenticated conversation session', async () => {
    const ensureSessionForAgent = jest
      .fn()
      .mockRejectedValueOnce(new Error('stop-after-open-session-resolution'));
    const restoreOwnedExtensionTarget = jest
      .fn()
      .mockRejectedValueOnce(new Error('stop-after-continuation-restore'));
    const { provider, resolveSpy } = createProvider({
      browserService: {
        ensureSessionForAgent,
        restoreOwnedExtensionTarget,
      } as Partial<BrowserService>,
    });
    const context = {
      agentId: 'root-agent',
      sessionId: 'conversation-session',
    };

    const openResult = await provider.callTool(
      'p1_browser',
      {
        action: 'open_tab',
        sessionId: 'stale-browser-local-session',
        url: 'https://console.aglit.app/',
        openInBackground: true,
      },
      context
    );
    expect(openResult.isError).toBe(true);
    expect(ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'conversation-session',
        agentId: 'root-agent',
        createNewTab: true,
        windowId: undefined,
      })
    );

    const continuedResult = await provider.callTool(
      'p1_browser',
      {
        action: 'view',
        sessionId: 'stale-browser-local-session',
        tabId: 2001,
      },
      context
    );
    expect(continuedResult.isError).toBe(true);
    expect(restoreOwnedExtensionTarget).toHaveBeenCalledWith(
      'root-agent',
      'conversation-session',
      2001,
      undefined
    );

    resolveSpy.mockRestore();
  });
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
      if (tokenName === 'WindowManagementService') {
        return {
          getWindowIdentity: jest.fn().mockResolvedValue(null),
        };
      }
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn(),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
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

  it('avoids prebinding untargeted navigate to the active chat tab inside a real conversation', async () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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
    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserSessionTool.execute).toHaveBeenCalledTimes(1);

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('chat-session-123');
    expect(toolArgs.tabId).toBeUndefined();
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('chat-session-123');
    expect(executionContext.tabId).toBeUndefined();
    expect(executionContext.windowId).toBeUndefined();
    expect(context.sessionId).toBe('chat-session-123');
    expect(context.tabId).toBeUndefined();
    expect(context.windowId).toBeUndefined();

    resolveSpy.mockRestore();
  });

  it('uses the agent-scoped browser session for explicit resumed session ids', async () => {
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
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserSession = {
      sessionId: 'agle-p0-finish-iris-mr1by36x',
      windowId: 'browser-1',
      runtime: 'chrome',
      page: {
        url: jest.fn(() => 'https://console.aglit.ai/'),
      },
    };
    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'agle-p0-finish-iris-mr1by36x',
        windowId: 'browser-1',
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn((_agentId?: string, sessionId?: string) =>
        sessionId === 'agle-p0-finish-iris-mr1by36x' ? browserSession : undefined
      ),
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

    await provider.callTool(
      'p1_browser',
      {
        action: 'view',
        sessionId: 'agle-p0-finish-iris-mr1by36x',
        tabId: 123,
      },
      {
        agentId: 'aglit-agle-agent',
        sessionId: 'agle-p0-finish-iris-mr1by36x',
      }
    );

    expect(browserService.getSessionForAgent).toHaveBeenCalledWith(
      'aglit-agle-agent',
      'agle-p0-finish-iris-mr1by36x',
      undefined
    );
    expect(browserService.getSession).not.toHaveBeenCalledWith('agle-p0-finish-iris-mr1by36x');
    expect(browserService.triggerBackgroundCapture).toHaveBeenCalledWith(
      'agle-p0-finish-iris-mr1by36x',
      'https://console.aglit.ai/',
      'p1_browser',
      'aglit-agle-agent',
      'browser-1'
    );

    resolveSpy.mockRestore();
  });

  it('does not inject stale implicit tab/window targets into untargeted list_tabs', async () => {
    const browserSessionTool = createFakeTool('p1_browser');
    const browserActionTool = createFakeTool('p1_browser_action');
    browserSessionTool.execute.mockResolvedValue({
      content: [
        { type: 'text', text: 'Duplicated verbose tab inventory.' },
        {
          type: 'resource_link',
          name: 'Browser frame',
          uri: '/session-assets/root-agent/chat-session-123/browser/frame.png',
        },
      ],
      isError: false,
      _meta: {
        action: 'list_tabs',
        sessionId: 'chat-session-123',
        tabs: [{ tabId: 17, title: 'Aglit Workspace', url: 'https://console.aglit.app/' }],
        totalTabs: 1,
        activeTabIndex: 0,
      },
    });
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
      getSessionForAgent: jest.fn(() => undefined),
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

    (provider as any).defaultBrowserIds.set('root-agent::chat-session-123', '644944534');

    const context: ToolExecutionContext = {
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'list_tabs',
      },
      context
    );

    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserService.resolveSessionIdForAgent).not.toHaveBeenCalled();
    expect(browserSessionTool.execute).toHaveBeenCalledTimes(1);

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('chat-session-123');
    expect(toolArgs.tabId).toBeUndefined();
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('chat-session-123');
    expect(executionContext.tabId).toBeUndefined();
    expect(executionContext.windowId).toBeUndefined();
    expect(context.sessionId).toBe('chat-session-123');
    expect(context.tabId).toBeUndefined();
    expect(context.windowId).toBeUndefined();
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Found 1 browser tab(s).\ntabIds: 17\n- tabId=17 Aglit Workspace https://console.aglit.app/',
      },
      {
        type: 'resource_link',
        name: 'Browser frame',
        uri: '/session-assets/root-agent/chat-session-123/browser/frame.png',
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      action: 'list_tabs',
      success: true,
      target: { sessionId: 'chat-session-123' },
      result: {
        totalTabs: 1,
        activeTabIndex: 0,
      },
    });

    resolveSpy.mockRestore();
  });

  it('does not inject stale implicit tab/window targets into untargeted list_windows', async () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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

    (provider as any).defaultBrowserIds.set('root-agent::chat-session-123', '644944534');

    const context: ToolExecutionContext = {
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'list_windows',
      },
      context
    );

    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserService.resolveSessionIdForAgent).not.toHaveBeenCalled();
    expect(browserSessionTool.execute).toHaveBeenCalledTimes(1);

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('chat-session-123');
    expect(toolArgs.tabId).toBeUndefined();
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('chat-session-123');
    expect(executionContext.tabId).toBeUndefined();
    expect(executionContext.windowId).toBeUndefined();
    expect(context.sessionId).toBe('chat-session-123');
    expect(context.tabId).toBeUndefined();
    expect(context.windowId).toBeUndefined();

    resolveSpy.mockRestore();
  });

  it('preserves an explicit native windowId for list_tabs', async () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    await provider.callTool(
      'p1_browser',
      {
        action: 'list_tabs',
        windowId: '8486',
      },
      context
    );

    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.windowId).toBe('8486');
    expect(executionContext.sessionId).toBe('chat-session-123');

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
      getSessionForAgent: jest.fn(() => undefined),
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

  it('does not inject ensured tabId into navigate when caller only provides windowId', async () => {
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
        tabId: 644937837,
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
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
        windowId: '644937837',
        url: 'https://chatgpt.com/',
      },
      context
    );

    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'browser-session-chatgpt',
        windowId: '644937837',
      })
    );
    const [toolArgs, executionContext] = browserSessionTool.execute.mock.calls[0];
    expect(toolArgs.sessionId).toBe('browser-session-chatgpt');
    expect(toolArgs.tabId).toBeUndefined();
    expect(toolArgs.windowId).toBeUndefined();
    expect(executionContext.sessionId).toBe('browser-session-chatgpt');
    expect(executionContext.tabId).toBeUndefined();
    expect(executionContext.windowId).toBeUndefined();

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
      getSessionForAgent: jest.fn(() => undefined),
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
    expect(toolArgs.windowId).toBe('644937837');
    expect(toolArgs.appId).toBe('com.google.Chrome');
    expect(executionContext.sessionId).toBe('browser-session-chatgpt');
    expect(executionContext.tabId).toBe(644937837);
    expect(executionContext.windowId).toBe('644937837');
    expect(context.sessionId).toBe('browser-session-chatgpt');
    expect(context.tabId).toBe(644937837);
    expect(context.windowId).toBe('644937837');

    resolveSpy.mockRestore();
  });

  it('preserves windowId for select_file when tabId is provided', async () => {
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
        tabId: 644937837,
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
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
        action: 'select_file',
        filePath: '/tmp/example.png',
        windowId: '644937837',
        tabId: 644937837,
      },
      context
    );

    const executedCalls =
      browserActionTool.execute.mock.calls.length > 0
        ? browserActionTool.execute.mock.calls
        : browserSessionTool.execute.mock.calls;
    const [toolArgs, executionContext] = executedCalls[0];
    expect(toolArgs.sessionId).toBe('browser-session-chatgpt');
    expect(toolArgs.tabId).toBe(644937837);
    expect(toolArgs.windowId).toBe('644937837');
    expect(executionContext.sessionId).toBe('browser-session-chatgpt');
    expect(executionContext.tabId).toBe(644937837);
    expect(executionContext.windowId).toBe('644937837');
    expect(context.sessionId).toBe('browser-session-chatgpt');
    expect(context.tabId).toBe(644937837);
    expect(context.windowId).toBe('644937837');

    resolveSpy.mockRestore();
  });

  it('auto-populates windowId and appId for tab-targeted browser actions', async () => {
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
        tabId: 644937837,
      }),
      getSessionInfo: jest.fn(() => ({
        sessionId: 'browser-session-chatgpt',
        windowId: '644937837',
        browserType: 'chrome',
      })),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
      triggerBackgroundCapture: jest.fn(),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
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
        action: 'click',
        tabId: 644937837,
        selector: 'button[aria-label=\"Send\"]',
      },
      context
    );

    const executedCalls =
      browserActionTool.execute.mock.calls.length > 0
        ? browserActionTool.execute.mock.calls
        : browserSessionTool.execute.mock.calls;
    const [toolArgs, executionContext] = executedCalls[0];
    expect(toolArgs.tabId).toBe(644937837);
    expect(toolArgs.windowId).toBe('644937837');
    expect(toolArgs.appId).toBe('com.google.Chrome');
    expect(executionContext.tabId).toBe(644937837);
    expect(executionContext.windowId).toBe('644937837');
    expect(context.tabId).toBe(644937837);
    expect(context.windowId).toBe('644937837');

    resolveSpy.mockRestore();
  });

  it('requires explicit tabId for tab-scoped browser actions', async () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        code: 'document.title',
      },
      context
    );
    expect(result.isError).toBe(true);
    const resultText = (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
    expect(resultText).toContain(
      'tabId is required for p1_browser action "execute_javascript". Provide tabId explicitly.'
    );
    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserSessionTool.execute).not.toHaveBeenCalled();
    expect(browserActionTool.execute).not.toHaveBeenCalled();

    resolveSpy.mockRestore();
  });

  it('rejects non-numeric tabId values before dispatching browser actions', async () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'click',
        tabId: 'not-a-number',
        selector: '#send',
      },
      context
    );
    expect(result.isError).toBe(true);
    const resultText = (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
    expect(resultText).toContain('tabId must be a valid numeric browser tab identifier');
    expect(browserService.ensureSessionForAgent).not.toHaveBeenCalled();
    expect(browserSessionTool.execute).not.toHaveBeenCalled();
    expect(browserActionTool.execute).not.toHaveBeenCalled();

    resolveSpy.mockRestore();
  });

  it('rejects a non-numeric tabId even when the current browser session can be recovered', async () => {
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
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => 'browser-session-1'),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'browser-session-1',
        windowId: 'ext-task-browser-window',
        runtime: 'chrome',
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn((_agentId?: string, sessionId?: string, windowId?: string) => {
        if (sessionId === 'chat-session-123' && windowId === undefined) {
          return {
            sessionId: 'browser-session-1',
            windowId: 'ext-task-browser-window',
            runtime: 'chrome',
          };
        }
        return undefined;
      }),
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
      agentId: 'root-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        tabId: 'ext-task-browser-window',
        code: 'return 1;',
      },
      context
    );

    expect(result.isError).toBe(true);
    const resultText = (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
    expect(resultText).toContain('tabId must be a valid numeric browser tab identifier');
    expect(browserSessionTool.execute).not.toHaveBeenCalled();
    expect(browserActionTool.execute).not.toHaveBeenCalled();

    resolveSpy.mockRestore();
  });

  it('allows tab-scoped browser actions on window-scoped electron automation sessions without tabId', async () => {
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
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => 'electron-session-1'),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'electron-session-1',
        windowId: '989',
        runtime: 'electron-automation',
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => ({
        sessionId: 'electron-session-1',
        windowId: '989',
        runtime: 'electron-automation',
      })),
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
      agentId: 'ws-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'query_dom',
        windowId: '989',
        tabIndex: 1,
        selector: 'textarea',
      },
      context
    );

    expect(result.isError).toBe(false);
    expect(
      browserSessionTool.execute.mock.calls.length + browserActionTool.execute.mock.calls.length
    ).toBe(1);
    expect(browserService.getSessionForAgent).toHaveBeenCalledWith('ws-agent', undefined, '989');
    resolveSpy.mockRestore();
  });

  it('allows execute_javascript on an attached electron automation session without tabId', async () => {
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
          getWindowIdentity: jest.fn().mockResolvedValue({
            windowId: '2085',
            appId: 'com.meridian.desktop',
            appName: 'Meridian',
            windowName: 'Meridian',
          }),
        };
      }
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => 'electron-session-1'),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'electron-session-1',
        windowId: '2085',
        runtime: 'electron-automation',
      }),
      getSession: jest.fn(() => ({
        sessionId: 'electron-session-1',
        windowId: '2085',
        runtime: 'electron-automation',
      })),
      getSessionForAgent: jest.fn(() => ({
        sessionId: 'electron-session-1',
        windowId: '2085',
        runtime: 'electron-automation',
      })),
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
      agentId: 'ws-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        sessionId: 'electron-session-1',
        windowId: '2085',
        code: 'document.title',
      },
      context
    );

    expect(result.isError).toBe(false);
    expect(
      browserSessionTool.execute.mock.calls.length + browserActionTool.execute.mock.calls.length
    ).toBe(1);
    resolveSpy.mockRestore();
  });

  it('infers electron automation for real app windows without requiring tabId', async () => {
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
          getWindowIdentity: jest.fn().mockResolvedValue({
            windowId: '1024',
            appId: 'com.meridian.desktop',
            appName: 'Meridian',
            windowName: 'Meridian',
          }),
        };
      }
      throw new Error(`Unexpected resolve token: ${String(tokenName)}`);
    });

    const browserService = {
      generateBrowserId: jest.fn(() => 'browser-generated'),
      generateSessionId: jest.fn(() => 'session-fresh'),
      resolveSessionIdForAgent: jest.fn(() => undefined),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'chat-session-123',
        windowId: '1024',
        runtime: 'playwright',
      }),
      getSession: jest.fn(() => undefined),
      getSessionForAgent: jest.fn(() => undefined),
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
      agentId: 'ws-agent',
      sessionId: 'chat-session-123',
    };

    const result = await provider.callTool(
      'p1_browser',
      {
        action: 'click',
        windowId: '1024',
        x: 100,
        y: 200,
      },
      context
    );

    expect(result.isError).toBe(false);
    const executedCalls =
      browserActionTool.execute.mock.calls.length > 0
        ? browserActionTool.execute.mock.calls
        : browserSessionTool.execute.mock.calls;
    const [toolArgs] = executedCalls[0];
    expect(toolArgs).toEqual(
      expect.objectContaining({
        action: 'click',
        windowId: '1024',
        runtime: 'electron-automation',
      })
    );
    resolveSpy.mockRestore();
  });
});

describe('BrowserProvider getToolPreview', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-provider-preview-test-'));

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createProviderForPreview = (options?: {
    pageInfo?: { url?: string; title?: string } | null;
    tabs?: Array<{ id: number; url?: string; title?: string }>;
    pageInfoError?: Error;
    sessionInfo?: { browserType?: string } | null;
  }) => {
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

    const getPageInfo = options?.pageInfoError
      ? jest.fn(async () => {
          throw options.pageInfoError;
        })
      : jest.fn().mockResolvedValue(options?.pageInfo ?? null);

    const browserService = {
      getPageInfo,
      getSessionInfo: jest.fn().mockReturnValue(options?.sessionInfo ?? null),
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
      listTabs: jest.fn().mockResolvedValue(options?.tabs ?? []),
    } as unknown as ChromeExtensionService;

    const provider = new BrowserProvider(
      browserService,
      browserProfileService,
      sessionManager,
      chromeExtensionService
    );

    return {
      provider,
      browserService,
      chromeExtensionService,
      resolveSpy,
    };
  };

  it('hydrates browser preview metadata from session page info', async () => {
    const { provider, browserService, resolveSpy } = createProviderForPreview({
      pageInfo: {
        url: 'https://suno.com/home',
        title: 'Suno',
      },
    });

    const preview = await provider.getToolPreview(
      'p1_browser',
      {
        action: 'click',
        tabId: 644944323,
      },
      'browser-session-1'
    );

    expect((browserService as any).getPageInfo).toHaveBeenCalledWith('browser-session-1');
    expect(preview).toEqual({
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      displayName: 'Chrome',
      currentUrl: 'https://suno.com/home',
      url: 'https://suno.com/home',
      domain: 'suno.com',
      website: 'suno.com',
      appIcon: 'https://www.google.com/chrome/static/images/chrome-logo-m100.svg',
      tabName: 'Suno',
      windowName: 'Suno',
      title: 'Suno',
    });

    resolveSpy.mockRestore();
  });

  it('falls back to extension tab lookup when session page info is unavailable', async () => {
    const { provider, chromeExtensionService, resolveSpy } = createProviderForPreview({
      pageInfoError: new Error('missing session'),
      tabs: [
        { id: 7, url: 'https://example.org/path', title: 'Example Domain' },
        { id: 9, url: 'https://news.ycombinator.com', title: 'Hacker News' },
      ],
    });

    const preview = await provider.getToolPreview(
      'p1_browser',
      {
        action: 'scroll',
        tabId: 9,
      },
      'missing-session'
    );

    expect((chromeExtensionService as any).listTabs).toHaveBeenCalled();
    expect(preview).toEqual({
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      displayName: 'Chrome',
      currentUrl: 'https://news.ycombinator.com',
      url: 'https://news.ycombinator.com',
      domain: 'news.ycombinator.com',
      website: 'news.ycombinator.com',
      appIcon: 'https://www.google.com/chrome/static/images/chrome-logo-m100.svg',
      tabName: 'Hacker News',
      windowName: 'Hacker News',
      title: 'Hacker News',
    });

    resolveSpy.mockRestore();
  });

  it('returns browser-specific preview metadata for list_windows', async () => {
    const { provider, resolveSpy } = createProviderForPreview({
      sessionInfo: {
        browserType: 'chrome',
      },
    });

    const preview = await provider.getToolPreview(
      'p1_browser',
      {
        action: 'list_windows',
      },
      'browser-session-1'
    );

    expect(preview).toEqual({
      displayName: 'Chrome',
      appName: 'Chrome',
      appId: 'com.google.Chrome',
      actionLabel: 'List Browser Windows',
      appIcon: 'https://www.google.com/chrome/static/images/chrome-logo-m100.svg',
    });

    resolveSpy.mockRestore();
  });
});

describe('BrowserProvider operation queue keying', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-provider-queue-key-test-'));

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createProviderForQueueKey = () => {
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
      getSessionForAgent: jest.fn(() => undefined),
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

    return {
      provider,
      resolveSpy,
    };
  };

  it('returns a tab-scoped queue key when a tab target is resolved', () => {
    const { provider, resolveSpy } = createProviderForQueueKey();
    const key = (provider as any).buildBrowserOperationQueueKey({
      toolName: 'p1_browser',
      context: { agentId: 'agent-1', sessionId: 'session-1' } as ToolExecutionContext,
      resolvedSessionId: 'session-1',
      resolvedTabId: 42,
    });

    expect(key).toBe('tab:42');
    resolveSpy.mockRestore();
  });

  it('does not create a queue key when no tab target is resolved', () => {
    const { provider, resolveSpy } = createProviderForQueueKey();
    const key = (provider as any).buildBrowserOperationQueueKey({
      toolName: 'p1_browser',
      context: { agentId: 'agent-1', sessionId: 'session-1' } as ToolExecutionContext,
      resolvedSessionId: 'session-1',
    });

    expect(key).toBeNull();
    resolveSpy.mockRestore();
  });
});
