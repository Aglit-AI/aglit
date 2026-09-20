import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isRemoteSurfaceChatTarget,
  shouldIgnoreRemoteSessionAuthEventForChat,
} from './mobileRemoteSessionAuthEvents';

test('detects mobile chat targets that host remote desktop surfaces', () => {
  assert.equal(isRemoteSurfaceChatTarget({ surface: 'computer' }), true);
  assert.equal(isRemoteSurfaceChatTarget({ surface: 'terminal' }), true);
  assert.equal(isRemoteSurfaceChatTarget({ surface: 'chat' }), false);
  assert.equal(isRemoteSurfaceChatTarget(null), false);
});

test('repairs encrypted remote desktop auth mismatches from chat-mounted surfaces', () => {
  assert.equal(
    shouldIgnoreRemoteSessionAuthEventForChat({
      reason: 'client_key_mismatch',
      isRemoteSurface: false,
      mountedChatTarget: { surface: 'computer' },
    }),
    false
  );

  assert.equal(
    shouldIgnoreRemoteSessionAuthEventForChat({
      reason: 'e2e_decrypt_failed',
      isRemoteSurface: false,
      mountedChatTarget: { surface: 'terminal' },
    }),
    false
  );
});

test('keeps ordinary chat e2e auth events ignored', () => {
  assert.equal(
    shouldIgnoreRemoteSessionAuthEventForChat({
      reason: 'client_key_mismatch',
      isRemoteSurface: false,
      mountedChatTarget: { surface: 'chat' },
    }),
    true
  );
});

test('the native bridge can handle an ordinary chat mismatch after WebView repair fails', () => {
  assert.equal(
    shouldIgnoreRemoteSessionAuthEventForChat({
      reason: 'no_encryption_key',
      isRemoteSurface: false,
      mountedChatTarget: { surface: 'chat' },
      webRepairFailed: true,
    }),
    false
  );
});

test('never ignores non-e2e auth reasons', () => {
  assert.equal(
    shouldIgnoreRemoteSessionAuthEventForChat({
      reason: 'missing_session',
      isRemoteSurface: false,
      mountedChatTarget: { surface: 'chat' },
    }),
    false
  );
});
