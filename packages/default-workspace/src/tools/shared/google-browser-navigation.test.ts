import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseGoogleBrowserNavigateResponse,
  type GoogleBrowserNavigateRequest,
} from './google-browser-navigation';

test('Google OAuth navigation uses the current typed browser request and parses its result', () => {
  const request = {
    action: 'navigate',
    url: 'https://accounts.google.com/o/oauth2/v2/auth',
    openInBackground: false,
  } satisfies GoogleBrowserNavigateRequest;
  assert.equal(request.action, 'navigate');
  assert.deepEqual(
    parseGoogleBrowserNavigateResponse({
      structuredResponse: {
        result: { success: true, target: { tabId: 42, windowId: 8 }, url: request.url },
      },
    }),
    { success: true, tabId: 42, targetTabId: undefined, windowId: 8, url: request.url }
  );
});

test('Google browser navigation preserves an outer tool failure', () => {
  assert.deepEqual(
    parseGoogleBrowserNavigateResponse({
      success: false,
      error: 'navigation_failed',
      result: { tabId: 42 },
    }),
    {
      success: false,
      tabId: 42,
      targetTabId: undefined,
      windowId: undefined,
      error: 'navigation_failed',
    }
  );
});

test('browser view proof retains session-scoped assets and rejects failed captures', async () => {
  const { readGoogleBrowserProof } = await import('./google-browser-navigation');
  assert.deepEqual(
    readGoogleBrowserProof({
      _meta: {
        sessionAssetUri: 'session://proof/sheet.png',
        screenshotPath: '/local/sheet.png',
      },
    }),
    { screenshotPath: 'session://proof/sheet.png', sessionAssetUri: 'session://proof/sheet.png' }
  );
  assert.deepEqual(
    readGoogleBrowserProof({ isError: true, _meta: { screenshotPath: '/bad.png' } }),
    {}
  );
  assert.deepEqual(readGoogleBrowserProof({ screenshotPath: '/proof.png' }), {
    screenshotPath: '/proof.png',
  });
  assert.deepEqual(readGoogleBrowserProof({ content: [] }), {});
});
