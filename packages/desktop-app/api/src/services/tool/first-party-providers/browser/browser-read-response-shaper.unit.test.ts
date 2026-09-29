/// <reference types="jest" />

import type { CallToolResult } from '@aglit-ai/types';

import { shapeBrowserReadResponse } from './browser-read-response-shaper';

const proofUri = '/session-assets/agent/session/browsers/tab/frame-123.png';

const baseResult = (action: string, extraMeta: Record<string, unknown>): CallToolResult => ({
  content: [
    { type: 'text', text: 'A long markdown summary that duplicates the structured result.' },
    { type: 'text', text: JSON.stringify(extraMeta) },
    {
      type: 'resource_link',
      name: 'Browser frame',
      uri: proofUri,
      description: 'Latest browser frame',
    },
    {
      type: 'resource_link',
      name: 'Secondary capture',
      uri: '/session-assets/agent/session/browsers/tab/secondary.png',
    },
  ],
  isError: false,
  metadata: {
    displayName: 'Example',
    actionLabel: 'Read Example',
    appIcon: 'data:image/png;base64,icon',
    capture: { entries: new Array(20).fill({ path: 'duplicate' }) },
  },
  _meta: {
    action,
    sessionId: 'browser-session',
    windowId: 'window-1',
    tabId: 42,
    targetTabId: '42',
    streamId: 'browser-tab-42',
    imageAssetUri: proofUri,
    capture: { entries: new Array(20).fill({ path: 'duplicate' }) },
    latestFramePath: proofUri,
    latestFrameHostPath: '/private/large/local/path.png',
    resources: { capture: 'duplicate', pageHtml: 'duplicate' },
    ...extraMeta,
  },
});

describe('shapeBrowserReadResponse', () => {
  it.each([
    ['list', { browsers: [{ windowId: 'window-1' }], totalBrowsers: 1 }, 'browsers'],
    ['list_tabs', { tabs: [{ tabId: 42 }], totalTabs: 1 }, 'tabs'],
    ['list_windows', { windows: [{ browserWindowId: 7 }], totalWindows: 1 }, 'windows'],
    [
      'list_history',
      { sessions: [{ sessionId: 'history-1' }], returnedResults: 1, uniqueDomains: ['drop-me'] },
      'sessions',
    ],
    ['query_dom', { queryDom: { matches: [{ text: 'Hello' }], returnedCount: 1 } }, 'matches'],
    [
      'execute_javascript',
      { structuredResponse: { success: true, result: { value: 7 } }, script: 'large source' },
      'result',
    ],
    [
      'view_logs',
      { consoleLogSnapshot: { entries: [{ level: 'warn', message: 'hello' }], total: 1 } },
      'entries',
    ],
    [
      'view_assets',
      {
        viewAssets: {
          assets: [{ type: 'image', url: 'https://example.com/a.png' }],
          returnedCount: 1,
        },
      },
      'assets',
    ],
  ])(
    'keeps one structured %s result without duplicate inventories',
    (action, extraMeta, resultKey) => {
      const shaped = shapeBrowserReadResponse(baseResult(action, extraMeta), { action });
      const structured = shaped.structuredContent as Record<string, any>;

      expect(structured.action).toBe(action);
      expect(structured.result[resultKey]).toBeDefined();
      expect(structured.target).toEqual({
        sessionId: 'browser-session',
        windowId: 'window-1',
        tabId: 42,
        targetTabId: '42',
        streamId: 'browser-tab-42',
      });
      expect(shaped.content).toHaveLength(2);
      expect(shaped.content?.filter(item => item.type === 'resource_link')).toHaveLength(1);
      expect((shaped._meta as Record<string, unknown>).capture).toBeUndefined();
      expect((shaped._meta as Record<string, unknown>).latestFrameHostPath).toBeUndefined();
      expect((shaped.metadata as Record<string, unknown>).capture).toBeUndefined();
    }
  );

  it('reduces navigation to target, page identity, and primary proof', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('navigate', { url: 'https://example.com/', title: 'Example' }),
      { action: 'navigate' },
      'resolved-session'
    );
    const structured = shaped.structuredContent as Record<string, any>;

    expect(structured.result).toEqual({
      success: true,
      runtime: 'chrome',
      url: 'https://example.com/',
      title: 'Example',
    });
    expect(structured.target).toEqual({
      sessionId: 'browser-session',
      windowId: 'window-1',
      tabId: 42,
      targetTabId: '42',
      streamId: 'browser-tab-42',
    });
    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'Navigated to https://example.com/ (tabId=42, windowId=window-1).',
    });
    expect(structured.imageAssetUri).toBe(proofUri);
  });

  it('makes a redirect visible without treating navigation as a failed tool call', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('navigate', {
        requestedUrl: 'https://example.com/public',
        url: 'https://example.com/login',
        title: 'Login',
        redirected: true,
      }),
      { action: 'navigate' }
    );
    expect((shaped.structuredContent as any).result).toMatchObject({
      success: true,
      requestedUrl: 'https://example.com/public',
      url: 'https://example.com/login',
      redirected: true,
    });
    expect((shaped.content?.[0] as { text: string }).text).toContain('Redirected to');
  });

  it('exposes the local screenshot path needed by p1_file view', () => {
    const localScreenshotPath = '/Users/admin/Library/Application Support/Aglit AI/agents/agent/sessions/session/browsers/tab/frame-123.png';
    const shaped = shapeBrowserReadResponse(
      baseResult('view', { url: 'https://example.com/', localScreenshotPath }),
      { action: 'view' }
    );

    expect(shaped.structuredContent).toMatchObject({
      result: { imageAssetUri: proofUri, localScreenshotPath },
    });
    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'Captured the browser view (tabId=42, windowId=window-1). Use localScreenshotPath with p1_file view; imageAssetUri is for proof links.',
    });
  });

  it('preserves errors exactly so diagnostic context is never lost', () => {
    const error: CallToolResult = {
      content: [{ type: 'text', text: 'Navigation failed: denied' }],
      isError: true,
      _meta: { action: 'navigate', windowId: 'window-1', reason: 'denied' },
    };

    expect(shapeBrowserReadResponse(error, { action: 'navigate' })).toBe(error);
  });

  it('projects the structured text contract when annotation metadata omits read results', () => {
    const shaped = shapeBrowserReadResponse(
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              action: 'list_tabs',
              tabs: [{ tabId: 42, title: 'Aglit Workspace' }],
              totalTabs: 1,
              activeTabIndex: 0,
            }),
          },
        ],
        isError: false,
        _meta: { action: 'list', sessionId: 'browser-session', tabId: 42 },
      },
      { action: 'list_tabs' }
    );

    expect(shaped.structuredContent).toMatchObject({
      result: {
        tabs: [{ tabId: 42, title: 'Aglit Workspace' }],
        totalTabs: 1,
        activeTabIndex: 0,
      },
    });
    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'Found 1 browser tab(s).\ntabIds: 42\n- tabId=42 Aglit Workspace',
    });
  });

  it('includes window ids in list_windows summaries', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('list_windows', {
        windows: [
          {
            browserWindowId: 7,
            totalTabs: 2,
            activeTabId: 42,
            activeTabTitle: 'Aglit Workspace',
          },
        ],
        totalWindows: 1,
      }),
      { action: 'list_windows' }
    );

    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'Found 1 browser window(s).\nwindowIds: 7\n- windowId=7 tabs=2 activeTabId=42 Aglit Workspace',
    });
  });

  it('keeps window snapshot URIs in list_windows structured results', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('list_windows', {
        windows: [
          {
            browserWindowId: 7,
            totalTabs: 2,
            activeTabId: 42,
            activeTabTitle: 'Aglit Workspace',
            sessionAssetUri: '/session-assets/aglit-agle-agent/session-1/browser/listings/window.webp',
          },
        ],
        totalWindows: 1,
        windowPreviews: [
          {
            browserWindowId: 7,
            sessionAssetUri: '/session-assets/aglit-agle-agent/session-1/browser/listings/window.webp',
            tabStripSessionAssetUri:
              '/session-assets/aglit-agle-agent/session-1/browser/listings/tabs.webp',
          },
        ],
        imageAssetUri: '/session-assets/aglit-agle-agent/session-1/browser/listings/window-album.webp',
      }),
      { action: 'list_windows' }
    );

    expect(shaped.structuredContent).toMatchObject({
      imageAssetUri: '/session-assets/aglit-agle-agent/session-1/browser/listings/window-album.webp',
      result: {
        windows: [
          {
            browserWindowId: 7,
            sessionAssetUri:
              '/session-assets/aglit-agle-agent/session-1/browser/listings/window.webp',
          },
        ],
        windowPreviews: [
          {
            browserWindowId: 7,
            tabStripSessionAssetUri:
              '/session-assets/aglit-agle-agent/session-1/browser/listings/tabs.webp',
          },
        ],
      },
    });
  });

  it('includes routing ids on query_dom summaries', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('query_dom', {
        queryDom: { matches: [{ text: 'Hello' }], returnedCount: 1 },
      }),
      { action: 'query_dom' }
    );

    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'DOM query returned 1 match(es) (tabId=42, windowId=window-1).',
    });
  });

  it('returns compact page state and keeps the browser target for live streams', () => {
    const shaped = shapeBrowserReadResponse(
      baseResult('get_state', {
        browserState: {
          url: 'https://example.com/', title: 'Example',
          headings: ['Welcome'],
          elements: [{ id: 'snapshot:1', role: 'button', name: 'Continue' }],
        },
      }),
      { action: 'get_state' }
    );
    expect(shaped.structuredContent).toMatchObject({
      action: 'get_state', target: { tabId: 42, windowId: 'window-1' },
      result: { elements: [{ id: 'snapshot:1', name: 'Continue' }] },
    });
  });

  it.each(['query_dom', 'execute_javascript', 'view_logs'])(
    'is idempotent for already-shaped %s results',
    action => {
      const extraMetaByAction: Record<string, Record<string, unknown>> = {
        query_dom: {
          queryDom: { ok: true, matches: [{ text: 'Authenticated workspace' }], returnedCount: 1 },
        },
        execute_javascript: {
          structuredResponse: { success: true, stdout: 'ready', result: { ready: true } },
        },
        view_logs: {
          consoleLogSnapshot: {
            entries: [{ level: 'error', message: 'bootstrap failed' }],
            total: 1,
          },
        },
      };
      const once = shapeBrowserReadResponse(baseResult(action, extraMetaByAction[action]), {
        action,
      });
      const twice = shapeBrowserReadResponse(once, { action });

      expect(twice.structuredContent).toEqual(once.structuredContent);
      expect(twice.content?.[0]).toEqual(once.content?.[0]);
    }
  );

  it('does not alter mutating browser actions', () => {
    const click = baseResult('click', { clicked: true });
    expect(shapeBrowserReadResponse(click, { action: 'click' })).toBe(click);
  });
});
