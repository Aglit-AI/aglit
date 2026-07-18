import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMobileNotificationDeepLink,
  buildMobileNotificationResponseDeepLink,
  buildMobileNotificationResponseKey,
  resolveMobileNotificationReplyText,
} from './mobileNotificationTarget';

test('preserves an explicit notification deep link without additional context', () => {
  const deepLink = 'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1';
  assert.equal(buildMobileNotificationDeepLink({ deepLink, sessionId: 'ignored' }), deepLink);
});

test('enriches a legacy session link with remote scope and encrypted proof audit intent', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://session/agent-1/session-1?mode=chat',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      proofImageUrl: '/session-assets/agent-1/session-1/proof.png',
    }),
    'aglit-ai://session/agent-1/session-1?mode=chat&deviceId=device-1&workspaceId=workspace-1&audit=1'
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
    'aglit-ai://devices/device%201/workspaces/workspace%2F1/chats/session%2F1'
  );
});

test('opens an explicit scoped proof notification in audit mode', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1',
      proofImageUrl: '/session-assets/agent-1/session-1/proof.png',
    }),
    'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1?audit=1'
  );
});

test('does not infer proof agent from a mismatched session asset', () => {
  assert.equal(
    buildMobileNotificationDeepLink({
      deepLink: 'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1',
      proofImageUrl: '/session-assets/agent-1/session-2/proof.png',
    }),
    'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1?audit=1'
  );
});

test('keeps partial scope on the legacy session route', () => {
  assert.equal(
    buildMobileNotificationDeepLink({ sessionId: 'session-1', deviceId: 'device-1' }),
    'aglit-ai://session/root-agent/session-1?deviceId=device-1'
  );
});

test('does not create a notification target without a session', () => {
  assert.equal(buildMobileNotificationDeepLink({ agentId: 'agent-1' }), undefined);
});

test('carries notification reply text into the exact chat deep link', () => {
  assert.equal(
    buildMobileNotificationResponseDeepLink(
      { deepLink: 'aglit-ai://session/agent-1/session-1' },
      'reply',
      'Continue with the fix'
    ),
    'aglit-ai://session/agent-1/session-1?followup=Continue+with+the+fix'
  );
});

test('carries the selected notification follow-up into the chat deep link', () => {
  assert.equal(
    buildMobileNotificationResponseDeepLink(
      {
        deepLink: 'aglit-ai://session/agent-1/session-1',
        followUp2: 'Show proof',
      },
      'followup_2'
    ),
    'aglit-ai://session/agent-1/session-1?followup=Show+proof'
  );
});

test('uses notification request and action identity to deduplicate tap replay', () => {
  assert.equal(
    buildMobileNotificationResponseKey({
      actionIdentifier: 'view',
      notification: { request: { identifier: 'notification-1' } },
    }),
    'notification-1:view'
  );
});

test('resolves typed native replies without treating notification taps as messages', () => {
  assert.equal(resolveMobileNotificationReplyText({}, 'reply', '  Continue  '), 'Continue');
  assert.equal(resolveMobileNotificationReplyText({}, 'default', 'Do not send'), undefined);
});

test('resolves suggested follow-up actions from their matching payload field', () => {
  assert.equal(
    resolveMobileNotificationReplyText(
      { followUp1: 'First choice', followUp2: 'Second choice' },
      'followup_2'
    ),
    'Second choice'
  );
  assert.equal(resolveMobileNotificationReplyText({ followUp4: 'Invalid' }, 'followup_4'), undefined);
});
