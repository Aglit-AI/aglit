import test from 'node:test';
import assert from 'node:assert/strict';

import { parseDeepLink } from './mobileDeepLinks';

test('parses scoped mobile chat routes as session targets', () => {
  assert.deepEqual(
    parseDeepLink(
      'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1?agentId=agent-1&mode=chat&audit=1&loginToken=login-1'
    ),
    {
      type: 'session',
      agentId: 'agent-1',
      sessionId: 'session-1',
      mode: 'chat',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      audit: true,
      loginToken: 'login-1',
    }
  );
});

test('keeps scoped mobile chat collection routes as start targets', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://devices/device-1/workspaces/workspace-1/chats'), {
    type: 'start',
    deviceId: 'device-1',
    mode: 'chat',
    workspaceId: 'workspace-1',
  });
});

test('uses root-agent when scoped session routes omit agentId', () => {
  assert.deepEqual(
    parseDeepLink('aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-1'),
    {
      type: 'session',
      agentId: 'root-agent',
      sessionId: 'session-1',
      mode: null,
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      audit: false,
      loginToken: null,
    }
  );
});

test('decodes scoped mobile chat route path segments', () => {
  assert.deepEqual(
    parseDeepLink('aglit-ai://devices/device%201/workspaces/workspace%201/chats/session%201'),
    {
      type: 'session',
      agentId: 'root-agent',
      sessionId: 'session 1',
      mode: null,
      deviceId: 'device 1',
      workspaceId: 'workspace 1',
      audit: false,
      loginToken: null,
    }
  );
});
