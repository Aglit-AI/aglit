import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDeepLink } from '../links/mobileDeepLinks';

import {
  buildMobileNotificationDeepLink,
  buildMobileNotificationResponseDeepLink,
  buildMobileNotificationResponseKey,
  buildMobileNotificationSessionSnapshot,
  isNativeHandledNotificationAction,
  resolveMobileNotificationReplyText,
} from './mobileNotificationTarget';

test('preserves an explicit notification deep link without additional context', () => {
  const deepLink = 'aglit-ai://employees/device-1/chats/session-1';
  assert.equal(buildMobileNotificationDeepLink({ deepLink, sessionId: 'ignored' }), deepLink);
});

test('canonicalizes a legacy session link with explicit remote scope', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://session/agent-1/session-1?mode=chat',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      proofImageUrl: '/session-assets/agent-1/session-1/proof.png',
    }),
    'aglit-ai://employees/device-1/chats/session-1?mode=chat&audit=1'
  );
});

test('builds a scoped chat deep link from notification context', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      agentId: 'agent 1',
      sessionId: 'session/1',
      deviceId: 'device 1',
      workspaceId: 'workspace/1',
    }),
    'aglit-ai://employees/device%201/chats/session%2F1'
  );
});

test('opens an explicit scoped proof notification in audit mode', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://employees/device-1/chats/session-1',
      proofImageUrl: '/session-assets/agent-1/session-1/proof.png',
    }),
    'aglit-ai://employees/device-1/chats/session-1?audit=1'
  );
});

test('does not infer proof agent from a mismatched session asset', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://employees/device-1/chats/session-1',
      proofImageUrl: '/session-assets/agent-1/session-2/proof.png',
    }),
    'aglit-ai://employees/device-1/chats/session-1?audit=1'
  );
});

test('uses canonical device scope without guessing an agent', () => {
  assert.equal(
    buildMobileNotificationDeepLink({ sessionId: 'session-1', deviceId: 'device-1' }),
    'aglit-ai://employees/device-1/chats/session-1'
  );
});

test('does not create a notification target without a session', () => {
  assert.equal(buildMobileNotificationDeepLink({ agentId: 'agent-1' }), undefined);
});

test('builds an immediate placeholder from real notification content while chat restores', () => {
  const snapshot = buildMobileNotificationSessionSnapshot(
    { type: 'task_completed', title: 'Task finished', body: 'Deployment completed.' },
    { type: 'session', agentId: 'agent-1', sessionId: 'session-1' }
  );
  assert.equal(snapshot?.id, 'session-1');
  assert.equal(snapshot?.messages[0]?.content, 'Deployment completed.');
  assert.equal(snapshot?.sessionContext?.__aglitPlaceholderSnapshot, true);
});

test('does not turn a background reply into a navigation deep link', () => {
  assert.equal(
    buildMobileNotificationResponseDeepLink(
      { deepLink: 'aglit-ai://session/agent-1/session-1' },
      'reply',
      'Continue with the fix'
    ),
    'aglit-ai://session/agent-1/session-1'
  );
});

test('ignores legacy numbered follow-up actions for navigation', () => {
  assert.equal(
    buildMobileNotificationResponseDeepLink(
      {
        deepLink: 'aglit-ai://session/agent-1/session-1',
        followUp2: 'Show proof',
      },
      'followup_2'
    ),
    'aglit-ai://session/agent-1/session-1'
  );
});

test('uses notification request and action identity to deduplicate tap replay', () => {
  assert.equal(
    buildMobileNotificationResponseKey({
      actionIdentifier: 'view_session',
      notification: { request: { identifier: 'notification-1' } },
    }),
    'notification-1:view_session'
  );
});

test('opening an approval notification navigates, but approval actions do not', () => {
  const data = {
    type: 'tool_approval_required',
    agentId: 'aglit-agle-agent',
    sessionId: 'approval-session',
    deviceId: 'device-1',
    workspaceId: 'workspace-1',
    proofImageUrl:
      '/session-assets/aglit-agle-agent/approval-session/approval-notifications/approval-tool.png',
  };

  assert.equal(
    buildMobileNotificationResponseDeepLink(data),
    'aglit-ai://employees/device-1/chats/approval-session'
  );
  assert.equal(
    buildMobileNotificationResponseDeepLink({
      ...data,
      deepLink: 'aglit-ai://employees/device-1/chats/approval-session',
    }),
    'aglit-ai://employees/device-1/chats/approval-session?deviceId=device-1'
  );
  assert.equal(buildMobileNotificationResponseDeepLink(data, 'unknown'), undefined);
  assert.equal(buildMobileNotificationResponseDeepLink(data, 'approve'), undefined);
  assert.equal(buildMobileNotificationResponseDeepLink(data, 'reject'), undefined);
  assert.equal(
    buildMobileNotificationResponseDeepLink(data, 'view_session'),
    'aglit-ai://employees/device-1/chats/approval-session'
  );
});

test('short-circuits duplicate iOS background actions before React Native navigation', () => {
  for (const action of [
    'reply',
    'approve',
    'reject',
    'add_todo',
    'reopen_todo',
    'send_clarification',
  ]) {
    assert.equal(isNativeHandledNotificationAction('ios', action), true, action);
    assert.equal(isNativeHandledNotificationAction('android', action), false, action);
  }
  assert.equal(isNativeHandledNotificationAction('ios', 'view_session'), false);
  assert.equal(isNativeHandledNotificationAction('ios', 'default'), false);
});

test('resolves typed native replies without treating notification taps as messages', () => {
  assert.equal(resolveMobileNotificationReplyText({}, 'reply', '  Continue  '), 'Continue');
  assert.equal(resolveMobileNotificationReplyText({}, 'default', 'Do not send'), undefined);
});

test('does not treat legacy suggested follow-ups as native replies', () => {
  assert.equal(
    resolveMobileNotificationReplyText(
      { followUp1: 'First choice', followUp2: 'Second choice' },
      'followup_2'
    ),
    undefined
  );
  assert.equal(
    resolveMobileNotificationReplyText({ followUp4: 'Invalid' }, 'followup_4'),
    undefined
  );
});

for (const type of ['todo_completed', 'session_completed', 'tool_approval_required']) {
  test(`${type} notification tap resolves to its exact employee session`, () => {
    const deepLink = buildMobileNotificationResponseDeepLink({
      type,
      deviceId: 'employee device',
      workspaceId: 'workspace-1',
      sessionId: 'session/1',
      agentId: 'employee-agent',
    });
    assert.ok(deepLink);
    const target = parseDeepLink(deepLink);
    assert.equal(target?.type, 'session');
    if (target?.type !== 'session') assert.fail('Expected session target');
    assert.equal(target.deviceId, 'employee device');
    assert.equal(target.sessionId, 'session/1');
  });
}
