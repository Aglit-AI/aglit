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

  it('matches browser streams by tabName hint', () => {
    const streams = [
      {
        streamId: '300',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '300',
        tabId: '300',
        tabName: 'Datadog Dashboards',
        windowName: 'Google Chrome',
      },
      {
        streamId: '301',
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowId: '301',
        tabId: '301',
        tabName: 'ChatGPT',
        windowName: 'Google Chrome',
      },
    ];

    const matched = findStreamMatchingHints(
      { appId: 'com.google.Chrome', tabName: 'ChatGPT' },
      streams
    );
    expect(matched?.streamId).toBe('301');
  });
});
