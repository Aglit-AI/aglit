/// <reference types="jest" />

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
    hints: Record<string, unknown>,
    streams: Array<Record<string, unknown>>
  ): Record<string, unknown> | null =>
    (LiveStreamControllerService.prototype as any).findStreamMatchingHints(
      'p1_browser_click',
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

    const matched = findStreamMatchingHints({ tabId: '644907454' }, streams);
    expect(matched?.streamId).toBe('644907454');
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

    const matched = findStreamMatchingHints({ appId: 'com.google.Chrome', tabId: '200' }, streams);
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

    const matched = findStreamMatchingHints({ tabId: '300', windowId: '301' }, streams);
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

    const tabMatch = findStreamMatchingHints({ tabId: '401', appId: 'com.google.Chrome' }, streams);
    expect(tabMatch?.streamId).toBe('401');

    const windowMatch = findStreamMatchingHints(
      { windowId: '402', appId: 'com.google.Chrome' },
      streams
    );
    expect(windowMatch?.streamId).toBe('402');

    const appMatch = findStreamMatchingHints({ appId: 'com.google.Chrome' }, streams);
    expect(appMatch?.streamId).toBe('401');
  });
});

describe('LiveStreamControllerService stream publish normalization', () => {
  const resolvePublishedStreamId = (
    streamId: unknown,
    payload: { appId?: string | null; type?: string | null; tabId?: string | number | null }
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
});
