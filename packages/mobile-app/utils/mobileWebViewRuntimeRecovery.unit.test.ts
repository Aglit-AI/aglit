import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS,
  buildMobileWebViewInstanceKey,
  shouldRecoverMobileWebViewHydration,
} from './mobileWebViewRuntimeRecovery.ts';

test('uses one fresh WebView instance for each recovery navigation', () => {
  assert.equal(
    buildMobileWebViewInstanceKey({ reloadKey: 0, inspectable: true }),
    'mobile-auth-webview-inspectable-0'
  );
  assert.equal(
    buildMobileWebViewInstanceKey({ reloadKey: 1, inspectable: true }),
    'mobile-auth-webview-inspectable-1'
  );
  assert.equal(
    buildMobileWebViewInstanceKey({ reloadKey: 1, inspectable: false }),
    'mobile-auth-webview-production-1'
  );
});

test('waits for the shared web app to hydrate before accepting document load', () => {
  assert.equal(
    shouldRecoverMobileWebViewHydration({
      hasMainDebug: false,
      bridgeElapsedMs: MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS - 1,
    }),
    false
  );
  assert.equal(
    shouldRecoverMobileWebViewHydration({
      hasMainDebug: false,
      bridgeElapsedMs: MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS,
    }),
    true
  );
});

test('never reloads an already hydrated shared web app', () => {
  assert.equal(
    shouldRecoverMobileWebViewHydration({
      hasMainDebug: true,
      bridgeElapsedMs: MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS * 4,
    }),
    false
  );
});