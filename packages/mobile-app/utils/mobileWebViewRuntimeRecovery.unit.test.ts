import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS,
  buildMobileWebViewInstanceKey,
  resolveMobileWebViewReloadTarget,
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

const launchTarget = {
  agentId: 'agent',
  title: 'Chat',
  deviceId: 'device',
  workspaceId: 'workspace',
};
const currentTarget = { ...launchTarget, sessionId: 'opened-chat' };
const recovery = {
  isRecovery: true,
  launchTarget,
  currentTarget,
  deviceId: 'device',
  workspaceId: 'workspace',
};

test('recovery retains a conversation opened after launching New Chat', () => {
  assert.equal(resolveMobileWebViewReloadTarget(recovery), currentTarget);
});

test('recovery does not replay an old notification after navigating to New Chat', () => {
  assert.equal(
    resolveMobileWebViewReloadTarget({
      ...recovery,
      currentTarget: launchTarget,
      launchTarget: currentTarget,
    }),
    launchTarget
  );
});

test('an explicit external launch takes precedence over the open conversation', () => {
  assert.equal(resolveMobileWebViewReloadTarget({ ...recovery, isRecovery: false }), launchTarget);
});

test('recovery never restores a conversation from a different employee scope', () => {
  assert.equal(resolveMobileWebViewReloadTarget({ ...recovery, deviceId: 'other' }), null);
  assert.equal(resolveMobileWebViewReloadTarget({ ...recovery, workspaceId: 'other' }), null);
});

test('recovery before the first route report retains the initial deep link', () => {
  assert.equal(
    resolveMobileWebViewReloadTarget({
      ...recovery,
      currentTarget: null,
      launchTarget: currentTarget,
    }),
    currentTarget
  );
});
