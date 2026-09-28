import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGoogleBrowserNavigateResponse, type GoogleBrowserNavigateRequest } from './google-browser-navigation';

test('Google OAuth navigation uses the current typed browser request and parses its result', () => {
  const request = {
    action: 'navigate',
    url: 'https://accounts.google.com/o/oauth2/v2/auth',
    openInBackground: false,
  } satisfies GoogleBrowserNavigateRequest;
  assert.equal(request.action, 'navigate');
  assert.deepEqual(parseGoogleBrowserNavigateResponse({
    structuredResponse: { result: { success: true, target: { tabId: 42, windowId: 8 }, url: request.url } },
  }), { success: true, tabId: 42, targetTabId: undefined, windowId: 8, url: request.url });
});

test('Google browser navigation preserves an outer tool failure', () => {
  assert.deepEqual(parseGoogleBrowserNavigateResponse({
    success: false,
    error: 'navigation_failed',
    result: { tabId: 42 },
  }), { success: false, tabId: 42, targetTabId: undefined, windowId: undefined, error: 'navigation_failed' });
});
