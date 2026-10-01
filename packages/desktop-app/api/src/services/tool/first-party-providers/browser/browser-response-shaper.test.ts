/// <reference types="jest" />

import type { CallToolResult } from '@aglit-ai/types';

import { shapeBrowserActionResponse } from './browser-response-shaper';

const proofUri = '/session-assets/root-agent/session-1/browser/frame-123.png';

const noisyResult = (meta: Record<string, unknown> = {}): CallToolResult => ({
  content: [
    { type: 'text', text: 'Original action outcome' },
    {
      type: 'resource_link',
      name: 'Browser frame',
      uri: proofUri,
      description: 'Latest browser frame',
      _meta: {
        sessionAssetUri: proofUri,
        imageAssetUri: proofUri,
        localPath: '/tmp/frame-123.png',
      },
    },
    {
      type: 'text',
      text: `Proof imageAssetUri: ${proofUri}\nLocal browser frame path: /tmp/frame-123.png`,
    },
  ],
  isError: false,
  metadata: {
    appIcon: 'data:image/png;base64,large',
    url: 'https://example.com',
  },
  _meta: {
    action: 'click',
    agentId: 'root-agent',
    sessionId: 'session-1',
    windowId: 'window-1',
    tabId: 42,
    streamId: 'stream-1',
    appIcon: 'data:image/png;base64,large',
    capture: {
      entries: [{ sessionId: 'session-1', capturePath: '/tmp/capture' }],
    },
    imageAssetUri: proofUri,
    latestFramePath: proofUri,
    latestFrameHostPath: '/tmp/frame-123.png',
    beforeFrame: '/tmp/before.png',
    afterFrame: '/tmp/after.png',
    result: { duplicated: true },
    tabs: [{ tabId: 42 }, { tabId: 43 }],
    ...meta,
  },
});

describe('shapeBrowserActionResponse', () => {
  it.each([
    ['click', { clickType: 'left', x: 10, y: 20 }],
    ['type_text', { textLength: 5, selector: '#name' }],
    ['scroll', { deltaX: 0, deltaY: 120 }],
  ])('keeps the %s outcome and one scoped proof asset', (action, actionMeta) => {
    const shaped = shapeBrowserActionResponse(action, noisyResult(actionMeta));

    expect(shaped._meta).toMatchObject({
      action,
      success: true,
      sessionId: 'session-1',
      windowId: 'window-1',
      tabId: 42,
      imageAssetUri: proofUri,
      ...actionMeta,
    });
    expect(shaped.content).toHaveLength(2);
    expect(shaped.content?.[0]).toEqual({
      type: 'text',
      text: 'Original action outcome (tabId=42, windowId=window-1)',
    });
    expect(shaped.content?.filter(item => item.type === 'resource_link')).toHaveLength(1);
    expect(shaped.structuredContent).toMatchObject({
      action,
      success: true,
      target: {
        sessionId: 'session-1',
        windowId: 'window-1',
        tabId: 42,
      },
      imageAssetUri: proofUri,
    });
    expect(JSON.stringify(shaped)).not.toMatch(
      /beforeFrame|afterFrame|latestFramePath|latestFrameHostPath|capture|appIcon|localPath|"tabs"|"result"/
    );
  });

  it.each([
    [
      'open_tab',
      {
        action: 'new',
        tabId: 51,
        result: { pageIndex: 2, title: 'Docs', url: 'https://docs.example' },
      },
    ],
    [
      'switch_tab',
      { action: 'switch', tabId: 52, tabIndex: 3, title: 'Mail', url: 'https://mail.example' },
    ],
    [
      'close_tab',
      {
        action: 'close_tab',
        tabId: 53,
        result: { remainingPages: 4 },
        tabs: new Array(20).fill({}),
      },
    ],
  ])('flattens %s target details without tab inventories', (action, meta) => {
    const shaped = shapeBrowserActionResponse(action, noisyResult(meta), { tabId: 53 });
    const serialized = JSON.stringify(shaped);

    expect(shaped._meta).toMatchObject({ action, success: true });
    expect(serialized).not.toContain('"tabs"');
    expect(serialized).not.toContain('"result"');
    expect(serialized.length).toBeLessThan(JSON.stringify(noisyResult(meta)).length);
  });

  it('keeps switch-tab proof across repeated provider shaping', () => {
    const first = shapeBrowserActionResponse(
      'switch_tab',
      noisyResult({
        action: 'switch_tab',
        tabId: 52,
        tabIndex: 3,
        title: 'Mail',
        url: 'https://mail.example/',
      })
    );
    const second = shapeBrowserActionResponse('switch_tab', first);

    expect(second._meta).toMatchObject({
      action: 'switch_tab',
      success: true,
      imageAssetUri: proofUri,
    });
    expect(second.structuredContent).toMatchObject({
      action: 'switch_tab',
      success: true,
      imageAssetUri: proofUri,
    });
    expect(second.content?.filter(item => item.type === 'resource_link')).toEqual([
      expect.objectContaining({ uri: proofUri }),
    ]);
  });

  it('drops recorded steps while retaining the recording artifact and counts', () => {
    const result: CallToolResult = {
      content: [
        { type: 'text', text: JSON.stringify({ steps: new Array(100).fill({ type: 'click' }) }) },
      ],
      isError: false,
      _meta: {
        result: {
          action: 'stop_recording_actions',
          actionRecordingId: 'recording-1',
          totalActions: 100,
          recordingPath: '/session-assets/root-agent/session-1/recording.json',
          steps: new Array(100).fill({ type: 'click' }),
        },
      },
    };

    const shaped = shapeBrowserActionResponse('stop_recording_actions', result);

    expect(shaped._meta).toEqual({
      action: 'stop_recording_actions',
      success: true,
      actionRecordingId: 'recording-1',
      totalActions: 100,
      recordingPath: '/session-assets/root-agent/session-1/recording.json',
    });
    expect(JSON.stringify(shaped)).not.toContain('"steps"');
  });

  it.each(['download_file', 'check_download_progress'])(
    'preserves %s tracking state without browser capture metadata',
    action => {
      const shaped = shapeBrowserActionResponse(
        action,
        noisyResult({
          streamId: 'download-1',
          downloadStreamId: 'download-1',
          status: 'running',
          fileName: 'report.pdf',
          filePath: '/session-assets/root-agent/session-1/downloads/report.pdf',
          bytesDownloaded: 512,
          bytesExpected: 1024,
        })
      );

      expect(shaped._meta).toMatchObject({
        action,
        success: true,
        downloadStreamId: 'download-1',
      });
      expect(JSON.stringify(shaped)).not.toMatch(/capture|latestFrame|agentId|appIcon/);
    }
  );

  it('preserves structured errors and target identity', () => {
    const shaped = shapeBrowserActionResponse('click', {
      content: [{ type: 'text', text: 'Browser click failed: target disappeared' }],
      isError: true,
      _meta: {
        action: 'click',
        windowId: 'window-1',
        tabId: 42,
        error: 'target disappeared',
        capture: { entries: new Array(10).fill({}) },
      },
    });

    expect(shaped).toEqual({
      content: [{ type: 'text', text: 'Browser click failed: target disappeared' }],
      isError: true,
      structuredContent: {
        action: 'click',
        success: false,
        error: 'target disappeared',
        target: {
          windowId: 'window-1',
          tabId: 42,
          error: 'target disappeared',
        },
      },
      _meta: {
        action: 'click',
        success: false,
        windowId: 'window-1',
        tabId: 42,
        error: 'target disappeared',
      },
    });
  });

  it('returns the updated page state after an element ID action', () => {
    const shaped = shapeBrowserActionResponse(
      'click',
      noisyResult({
        elementId: 'snapshot:1',
        browserStateAfter: { title: 'Next page', elements: [] },
      })
    );
    expect(shaped.structuredContent).toMatchObject({
      action: 'click',
      success: true,
      state: { title: 'Next page', elements: [] },
    });
    expect(shaped._meta).toMatchObject({ elementId: 'snapshot:1' });
  });

  it('leaves non-targeted browser responses unchanged', () => {
    const result = noisyResult();
    expect(shapeBrowserActionResponse('view', result)).toBe(result);
  });
});

it('keeps text-only browser failures actionable for structured-only clients', () => {
  const result = shapeBrowserActionResponse('type_text', {
    isError: true,
    content: [{ type: 'text', text: 'Editable element is obstructed at its center' }],
    _meta: { tabId: 42 },
  });
  expect(result.structuredContent).toMatchObject({
    success: false,
    error: 'Editable element is obstructed at its center',
  });
  expect(result.isError).toBe(true);
});
