import { jest } from '@jest/globals';

import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from './e2e-tab-cleanup.js';

describe('e2e-tab-cleanup', () => {
  it('tracks nested windowId/tabId pairs from tool metadata', () => {
    const tracker = createBrowserTabCleanupTracker();
    trackBrowserResult(tracker, {
      rawResult: {
        _meta: {
          result: {
            windowId: '644938772',
            tabId: '644938772',
          },
        },
      },
    });

    expect(tracker.touchedWindowIds.has('644938772')).toBe(true);
    expect(tracker.touchedTabIdsByWindowId.get('644938772')).toEqual(new Set([644938772]));
    expect(tracker.touchedTabIds).toEqual(new Set([644938772]));
  });

  it('tracks tab ids without fabricating a window id', () => {
    const tracker = createBrowserTabCleanupTracker();
    trackBrowserResult(tracker, {
      rawResult: {
        _meta: {
          result: {
            tabId: 644938900,
          },
        },
      },
    });

    expect(tracker.touchedWindowIds.size).toBe(0);
    expect(tracker.touchedTabIdsByWindowId.size).toBe(0);
    expect(tracker.touchedTabIds).toEqual(new Set([644938900]));
  });

  it('attempts tabId-targeted close fallback when list_tabs cannot resolve the window', async () => {
    const tracker = createBrowserTabCleanupTracker();
    tracker.touchedWindowIds.add('644938772');
    tracker.touchedTabIdsByWindowId.set('644938772', new Set([644938772, 644938793]));

    const executeToolMock = jest.fn() as any;
    executeToolMock.mockRejectedValueOnce(new Error('list_tabs failed'));
    executeToolMock.mockResolvedValue({});
    const executeTool = executeToolMock as unknown as (...args: any[]) => Promise<unknown>;

    await cleanupTrackedBrowserTabs({
      harness: { executeTool },
      tracker,
      agentId: 'root-agent',
      sessionId: 'session-1',
    });

    expect(executeToolMock).toHaveBeenCalledWith(
      'p1_browser',
      { action: 'close_tab', windowId: '644938772', tabId: 644938772 },
      'root-agent',
      expect.any(Object)
    );
    expect(executeToolMock).toHaveBeenCalledWith(
      'p1_browser',
      { action: 'close_tab', windowId: '644938772', tabId: 644938793 },
      'root-agent',
      expect.any(Object)
    );
  });
});
