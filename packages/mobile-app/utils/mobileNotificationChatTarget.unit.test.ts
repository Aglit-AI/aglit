import assert from 'node:assert/strict';
import test from 'node:test';

import {
  matchesNotificationChatScope,
  reconcileNotificationChatTargetForSession,
  reconcileNotificationChatTargetForUrl,
} from './mobileNotificationChatTarget';

test('matches a notification chat target using only device and session', () => {
  assert.equal(
    matchesNotificationChatScope(
      {
        agentId: 'root-agent',
        deviceId: 'device-1',
        sessionId: 'session-1',
        title: 'Session',
      },
      'device-1',
    ),
    true
  );

  assert.equal(
    matchesNotificationChatScope(
      {
        agentId: 'root-agent',
        deviceId: 'device-1',
        title: 'Session',
      },
      'device-1',
    ),
    false
  );
});

test('clears one-time launch data after the notification session page finishes loading', () => {
  assert.deepEqual(
    reconcileNotificationChatTargetForUrl(
      {
        agentId: 'root-agent',
        deviceId: 'device-1',
        sessionId: 'session-1',
        title: 'Session',
        pendingLaunchMessage: 'Show proof',
        loginToken: 'token-1',
      },
      'https://console.aglit.ai/remote-access/chats/session-1'
    ),
    {
      agentId: 'root-agent',
      deviceId: 'device-1',
      sessionId: 'session-1',
      title: 'Session',
      pendingLaunchMessage: undefined,
      loginToken: null,
    }
  );
});

test('drops the notification override after navigation leaves the scoped session route', () => {
  assert.equal(
    reconcileNotificationChatTargetForUrl(
      {
        agentId: 'root-agent',
        deviceId: 'device-1',
        sessionId: 'session-1',
        title: 'Session',
      },
      'https://console.aglit.ai/remote-access'
    ),
    null
  );
});

test('preserves the requested chat and one-time data through session handoff documents', () => {
  const target = {
    agentId: 'agent-1',
    deviceId: 'device-1',
    sessionId: 'session-1',
    title: 'Existing chat',
    pendingLaunchMessage: 'Show proof',
    loginToken: 'token-1',
  };
  for (const url of [
    'about:blank',
    'https://console.aglit.ai/',
    'https://console.aglit.ai/remote-access/api/session/sync',
  ]) {
    assert.equal(reconcileNotificationChatTargetForUrl(target, url), target);
  }
});

test('reconciles the notification override to the latest scoped session reported by the webview', () => {
  assert.deepEqual(
    reconcileNotificationChatTargetForSession(
      {
        agentId: 'root-agent',
        deviceId: 'device-1',
        sessionId: 'session-1',
        title: 'Session',
        pendingLaunchMessage: 'Show proof',
        loginToken: 'token-1',
      },
      {
        deviceId: 'device-1',
        sessionId: 'session-2',
        agentId: 'agent-2',
      }
    ),
    {
      agentId: 'agent-2',
      deviceId: 'device-1',
      sessionId: 'session-2',
      title: 'Session',
      pendingLaunchMessage: undefined,
      loginToken: null,
    }
  );
});

test('leaves the notification override untouched when the reported session is outside the scoped route', () => {
  const target = {
    agentId: 'root-agent',
    deviceId: 'device-1',
    sessionId: 'session-1',
    title: 'Session',
  };
  assert.deepEqual(
    reconcileNotificationChatTargetForSession(target, {
      deviceId: 'device-2',
      sessionId: 'session-2',
      agentId: 'agent-2',
    }),
    target
  );
});
