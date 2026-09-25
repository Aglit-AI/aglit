/// <reference types="jest" />

import 'reflect-metadata';

import fs from 'node:fs';
import path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

import { BrowserAutomationService } from './browser-automation-service';

describe('browser stream presentation', () => {
  it('keeps the browser app title while preserving the page title as tab metadata', async () => {
    const service = Object.create(BrowserAutomationService.prototype) as any;
    service.extensionAppIconCache = null;

    const presentation = await service.resolveBrowserStreamPresentation({
      browserType: 'chrome',
      pageUrl: 'https://console.aglit.app/',
      pageTitle: 'Aglit',
      standardSiteName: 'Aglit',
      standardFaviconUrl: 'https://console.aglit.app/favicon.ico',
    });

    expect(presentation).toEqual(
      expect.objectContaining({
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        tabName: 'Aglit',
        windowName: 'Aglit',
      })
    );
  });

  it('prefers the scoped session asset URI for explicit view frames', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, './browser-automation-service.ts'),
      'utf8'
    );
    const methodStart = source.indexOf('async publishBrowserViewFrame(options:');
    const methodEnd = source.indexOf('async captureExtensionLiveFrameNow(', methodStart);
    const methodSource = source.slice(methodStart, methodEnd);

    expect(methodStart).toBeGreaterThanOrEqual(0);
    expect(methodSource.indexOf('this.toSessionAssetUri(screenshotPath)')).toBeLessThan(
      methodSource.indexOf('this.toSharedPath(screenshotPath)')
    );
  });
});
