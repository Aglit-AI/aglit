/// <reference types="jest" />

import 'reflect-metadata';

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

import { LiveStreamControllerService } from './live-stream-controller-service';

describe('LiveStreamControllerService tabId stream matching', () => {
  const findStreamMatchingHints = (
    normalizedToolId: string,
    hints: Record<string, unknown>,
    streams: Array<Record<string, unknown>>
  ): Record<string, unknown> | null =>
    (LiveStreamControllerService.prototype as any).findStreamMatchingHints(
      normalizedToolId,
      hints,
      streams
    );

  it('matches browser streams by tabId hint', () => {
    const streams = [
      {
        streamId: '644907453',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '644907453',
        tabId: '644907453',
        windowName: 'ChatGPT',
      },
      {
        streamId: '644907454',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '644907454',
        tabId: '644907454',
        windowName: 'Datadog',
      },
    ];

    const matched = findStreamMatchingHints('p1_browser_click', { tabId: '644907454' }, streams);
    expect(matched?.streamId).toBe('644907454');
  });

  it('prioritizes tabId hints over stale streamId hints for browser actions', () => {
    const streams = [
      {
        streamId: '644950797',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '644950797',
        tabId: '644950797',
        updatedAt: 100,
      },
      {
        streamId: '644950973',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '644950797',
        tabId: '644950973',
        updatedAt: 200,
      },
    ];

    const matched = findStreamMatchingHints(
      'p1_browser_execute_javascript',
      {
        streamId: '644950797',
        tabId: '644950973',
        appId: 'com.google.Chrome',
      },
      streams
    );
    expect(matched?.streamId).toBe('644950973');
  });

  it('does not fall back to stale streamId when a browser tabId hint has no match', () => {
    const streams = [
      {
        streamId: '644950797',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '644950797',
        tabId: '644950797',
        updatedAt: 100,
      },
    ];

    const matched = findStreamMatchingHints(
      'p1_browser_click',
      {
        streamId: '644950797',
        tabId: 'missing-tab-id',
        appId: 'com.google.Chrome',
      },
      streams
    );
    expect(matched).toBeNull();
  });

  it('matches browser streams by appId + tabId when windowId is absent', () => {
    const streams = [
      {
        streamId: '100',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '100',
        tabId: '100',
        windowName: 'Home',
      },
      {
        streamId: '200',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '200',
        tabId: '200',
        windowName: 'Search',
      },
    ];

    const matched = findStreamMatchingHints(
      'p1_browser_click',
      { appId: 'com.google.Chrome', tabId: '200' },
      streams
    );
    expect(matched?.streamId).toBe('200');
  });

  it('prioritizes tabId over windowId and appId', () => {
    const streams = [
      {
        streamId: '300',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '300',
        tabId: '300',
        updatedAt: 100,
        windowName: 'Google Chrome',
      },
      {
        streamId: '301',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '301',
        tabId: '301',
        updatedAt: 200,
        windowName: 'Google Chrome',
      },
    ];

    const matched = findStreamMatchingHints(
      'p1_browser_click',
      { tabId: '300', windowId: '301' },
      streams
    );
    expect(matched?.streamId).toBe('300');
  });

  it('aggregates matches in tabId -> windowId -> appId order and picks latest in each bucket', () => {
    const streams = [
      {
        streamId: '400',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '400',
        tabId: '400',
        updatedAt: 100,
      },
      {
        streamId: '401',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '401',
        tabId: '401',
        updatedAt: 300,
      },
      {
        streamId: '402',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '402',
        tabId: '402',
        updatedAt: 200,
      },
    ];

    const tabMatch = findStreamMatchingHints(
      'p1_browser_click',
      { tabId: '401', appId: 'com.google.Chrome' },
      streams
    );
    expect(tabMatch?.streamId).toBe('401');

    const windowMatch = findStreamMatchingHints(
      'p1_browser_click',
      { windowId: '402', appId: 'com.google.Chrome' },
      streams
    );
    expect(windowMatch?.streamId).toBe('402');

    const browserAppMatch = findStreamMatchingHints(
      'p1_browser_click',
      { appId: 'com.google.Chrome' },
      streams
    );
    expect(browserAppMatch).toBeNull();

    const desktopAppMatch = findStreamMatchingHints(
      'p1_desktop_view_application',
      { appId: 'com.google.Chrome' },
      streams
    );
    expect(desktopAppMatch).toBeNull();
  });
});

describe('LiveStreamControllerService stream publish normalization', () => {
  const resolvePublishedStreamId = (
    streamId: unknown,
    payload: {
      appId?: string | null;
      type?: string | null;
      tabId?: string | number | null;
      targetTabId?: string | number | null;
    }
  ): string | null =>
    (LiveStreamControllerService.prototype as any).resolvePublishedStreamId(streamId, payload);

  it('prefers tabId for browser stream publication when tabId is present', () => {
    const resolved = resolvePublishedStreamId('window-6449', {
      appId: 'com.google.Chrome',
      type: 'browser',
      tabId: '644907454',
    });
    expect(resolved).toBe('644907454');
  });

  it('keeps provided streamId for non-browser stream publication', () => {
    const resolved = resolvePublishedStreamId('terminal-1', {
      appId: 'com.apple.Terminal',
      type: 'terminal',
      tabId: '123',
    });
    expect(resolved).toBe('terminal-1');
  });

  it('uses targetTabId when tabId is absent for browser stream publication', () => {
    const resolved = resolvePublishedStreamId('window-6449', {
      appId: 'com.google.Chrome',
      type: 'browser',
      targetTabId: '644950973',
    });
    expect(resolved).toBe('644950973');
  });
});

describe('LiveStreamControllerService metadata hint extraction', () => {
  const deriveHints = (
    args?: Record<string, unknown>,
    metadataSources?: Array<Record<string, unknown> | null | undefined>
  ): Record<string, unknown> =>
    (LiveStreamControllerService.prototype as any).deriveStreamIdentityHintsFromMetadata(
      args,
      metadataSources
    );

  it('extracts tabId from targetTabId metadata', () => {
    const hints = deriveHints(undefined, [{ targetTabId: 644950973 }]);
    expect(hints.tabId).toBe('644950973');
  });
});

describe('LiveStreamControllerService action metadata persistence', () => {
  const createService = (state: Record<string, any>) => {
    const updateStream = jest.fn(
      (_agentId: string, _sessionId: string, streamId: string, update: object) => {
        state[streamId] = { ...state[streamId], ...update };
      }
    );
    const service = Object.create(LiveStreamControllerService.prototype) as any;
    service.streamStateRepository = {
      loadState: jest.fn().mockReturnValue(state),
      updateStream,
    };
    service.broadcastAnnotationEvent = jest.fn().mockResolvedValue(undefined);
    return { service, updateStream };
  };

  it('uses the tool reason when a query stream only has its generated id as a name', async () => {
    const state: Record<string, any> = {
      'aglit-query-session-1': {
        streamId: 'aglit-query-session-1',
        streamType: 'terminal',
        appId: 'terminal',
        appName: 'Terminal',
        windowId: 'aglit-query-session-1',
        windowName: 'aglit-query-session-1',
        displayName: 'aglit-query-session-1',
        createdAt: 1,
        updatedAt: 1,
        annotations: [],
      },
    };
    const { service } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'aglit-query-session-1',
      {
        _meta: {
          action: 'query',
          appId: 'terminal',
          toolId: 'p1_terminal',
          toolReason: 'Inspect the terminal query output',
          windowId: 'aglit-query-session-1',
        },
      },
      'terminal'
    );

    expect(state['aglit-query-session-1'].displayName).toBe('Inspect the terminal query output');
  });

  it('keeps a site favicon when a browser action supplies only its generic icon', async () => {
    const favicon = 'https://console.aglit.app/favicon.png';
    const state: Record<string, any> = {
      'browser-tab-7': {
        streamId: 'browser-tab-7',
        streamType: 'browser',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        appIcon: favicon,
        windowId: 'browser-window-1',
        tabId: '7',
        windowName: 'Aglit',
        createdAt: 1,
        updatedAt: 1,
        annotations: [],
      },
    };
    const { service, updateStream } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'browser-tab-7',
      {
        _meta: {
          action: 'view',
          appId: 'com.google.Chrome',
          appIcon: 'https://www.google.com/chrome/static/images/chrome-logo-m100.svg',
          toolId: 'p1_browser',
          windowId: 'browser-window-1',
          tabId: '7',
        },
      },
      'browser'
    );

    expect(updateStream).toHaveBeenCalled();
    expect(state['browser-tab-7'].appIcon).toBe(favicon);
  });

  it('does not use a browser action reason as a generated stream title', async () => {
    const state: Record<string, any> = {
      'browser-stream-session-1': {
        streamId: 'browser-stream-session-1',
        streamType: 'browser',
        appId: 'browser',
        appName: 'Browser',
        windowId: 'browser-stream-session-1',
        windowName: 'Window',
        displayName: 'browser-stream-session-1',
        createdAt: 1,
        updatedAt: 1,
        annotations: [],
      },
    };
    const { service } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'browser-stream-session-1',
      {
        _meta: {
          action: 'navigate',
          appId: 'browser',
          toolId: 'p1_browser',
          toolReason: 'Open the account settings page',
          windowId: 'browser-stream-session-1',
        },
      },
      'browser'
    );

    expect(state['browser-stream-session-1'].displayName).toBe('browser-stream-session-1');
  });

  it('uses explicit browser presentation metadata instead of click diagnostics', async () => {
    const state: Record<string, any> = {
      'browser-stream-session-1': {
        streamId: 'browser-stream-session-1',
        streamType: 'browser',
        appId: 'com.google.Chrome',
        appName: 'Chrome',
        windowId: 'browser-window-1',
        windowName: 'Account settings',
        displayName: 'browser-stream-session-1',
        tabName: 'Account settings',
        createdAt: 1,
        updatedAt: 1,
        annotations: [],
      },
    };
    const { service } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'browser-stream-session-1',
      {
        _meta: {
          action: 'click',
          appId: 'com.google.Chrome',
          displayName: 'Aglit AI',
          toolId: 'p1_browser',
          toolReason: 'Clicked at (738, 391)',
          windowId: 'browser-window-1',
          windowName: 'CLICKED 738 391',
          tabId: '7',
          tabName: 'CLICKED 738 391',
        },
      },
      'browser'
    );

    expect(state['browser-stream-session-1']).toMatchObject({
      displayName: 'Aglit AI',
      windowName: 'Account settings',
      tabName: 'Account settings',
    });
  });

  it('does not replace an existing descriptive display name with a later tool reason', async () => {
    const state: Record<string, any> = {
      'aglit-query-session-1': {
        streamId: 'aglit-query-session-1',
        streamType: 'terminal',
        appId: 'terminal',
        appName: 'Terminal',
        windowId: 'aglit-query-session-1',
        windowName: 'aglit-query-session-1',
        displayName: 'Inspect the terminal query output',
        createdAt: 1,
        updatedAt: 1,
        annotations: [],
      },
    };
    const { service } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'aglit-query-session-1',
      {
        _meta: {
          action: 'query',
          appId: 'terminal',
          toolId: 'p1_terminal',
          toolReason: 'Run a second repository search',
          windowId: 'aglit-query-session-1',
        },
      },
      'terminal'
    );

    expect(state['aglit-query-session-1'].displayName).toBe('Inspect the terminal query output');
  });

  it('keeps the terminal opening reason as the display name after later actions', async () => {
    const existingStream = {
      streamId: 'terminal-1',
      streamType: 'terminal',
      appId: 'terminal',
      appName: 'Terminal',
      windowId: 'terminal-1',
      windowName: 'open',
      createdAt: 1,
      updatedAt: 1,
      annotations: [],
    };
    const state: Record<string, any> = { 'terminal-1': existingStream };
    const { service, updateStream } = createService(state);

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'terminal-1',
      {
        _meta: {
          action: 'open',
          appId: 'terminal',
          displayName: 'Run the local verification server',
          toolId: 'p1_terminal',
          toolReason: 'Run the local verification server',
          windowId: 'terminal-1',
        },
      },
      'terminal'
    );

    await service.annotateLiveStreamWithAction(
      'root-agent',
      'session-1',
      'terminal-1',
      {
        _meta: {
          action: 'view',
          appId: 'terminal',
          displayName: 'Terminal',
          toolId: 'p1_terminal',
          toolReason: 'Check the server output',
          windowId: 'terminal-1',
        },
      },
      'terminal'
    );

    expect(updateStream).toHaveBeenCalledWith(
      'root-agent',
      'session-1',
      'terminal-1',
      expect.objectContaining({
        displayName: 'Run the local verification server',
      })
    );
    expect(state['terminal-1'].displayName).toBe('Run the local verification server');
  });
});
