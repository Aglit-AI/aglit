import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS,
  isMobileWebViewDocumentHttpError,
  applyMobileWebViewRuntimeFailureRecovery,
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

test('preserves an employee-selection shell while the selected chat is unavailable', () => {
  assert.equal(
    shouldRecoverMobileWebViewHydration({
      hasMainDebug: false,
      hasEmployeeSelector: true,
      bridgeElapsedMs: MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS * 2,
    }),
    false
  );
  assert.equal(
    shouldRecoverMobileWebViewHydration({
      hasMainDebug: false,
      hasEmployeeSelector: 'true',
      bridgeElapsedMs: MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS,
    }),
    true
  );
});

test('slow mobile hydration after three seconds has time to settle without reloading', () => {
  for (const bridgeElapsedMs of [3_000, 5_000, 15_000, 30_000, 59_999]) {
    assert.equal(
      shouldRecoverMobileWebViewHydration({ hasMainDebug: false, bridgeElapsedMs }),
      false
    );
  }
});

function recoveryHarness() {
  let reloads = 0,
    notices = 0,
    unavailable = 0;
  let previousRecoveryKey: string | null = null;
  return {
    recover(
      overrides: Partial<Parameters<typeof applyMobileWebViewRuntimeFailureRecovery>[0]> = {}
    ) {
      previousRecoveryKey = applyMobileWebViewRuntimeFailureRecovery({
        sourceIsRemoteSurface: false,
        renderedChatTargetKey: 'device:workspace',
        kind: 'runtime-error',
        detail: 'first failure',
        hasHydrated: false,
        previousRecoveryKey,
        markNotReady: () => unavailable++,
        notifyWebView: () => notices++,
        reloadWebView: () => reloads++,
        ...overrides,
      });
    },
    counts: () => ({ reloads, notices, unavailable }),
  };
}

test('alternating bootstrap/runtime errors cannot repeatedly destroy the WebView', () => {
  const h = recoveryHarness();
  for (let index = 0; index < 20; index++) {
    h.recover({
      kind: index % 2 ? 'unhandled-rejection' : 'hydration-timeout',
      detail: `failure ${index}`,
    });
  }
  assert.deepEqual(h.counts(), { reloads: 1, notices: 1, unavailable: 1 });
});

test('ordinary errors in a hydrated chat preserve active voice and the mounted UI', () => {
  const h = recoveryHarness();
  for (const kind of ['runtime-error', 'unhandled-rejection', 'module-bootstrap-error']) {
    h.recover({ hasHydrated: true, kind });
  }
  assert.deepEqual(h.counts(), { reloads: 0, notices: 0, unavailable: 0 });
});

test('bootstrap recovery remains available after switching to a different target', () => {
  const h = recoveryHarness();
  h.recover();
  h.recover({ renderedChatTargetKey: 'other-device:workspace' });
  assert.deepEqual(h.counts(), { reloads: 2, notices: 2, unavailable: 2 });
});

test('remote-surface events do not consume primary chat bootstrap recovery', () => {
  const h = recoveryHarness();
  h.recover({ sourceIsRemoteSurface: true });
  assert.deepEqual(h.counts(), { reloads: 0, notices: 0, unavailable: 0 });
  h.recover();
  assert.equal(h.counts().reloads, 1);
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

test('only a document HTTP failure invalidates page readiness', () => {
  const documentUrl = 'https://console.aglit.ai/employees/device/chats/session';
  assert.equal(isMobileWebViewDocumentHttpError(documentUrl, documentUrl), true);
  assert.equal(isMobileWebViewDocumentHttpError(documentUrl + '/thumbnail', documentUrl), false);
  assert.equal(isMobileWebViewDocumentHttpError(undefined, documentUrl), false);
});
