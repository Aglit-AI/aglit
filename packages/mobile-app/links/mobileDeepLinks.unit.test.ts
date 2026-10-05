import test from 'node:test';
import assert from 'node:assert/strict';

import { parseDeepLink } from './mobileDeepLinks';

test('parses scoped mobile chat routes as session targets', () => {
  assert.deepEqual(
    parseDeepLink(
      'aglit-ai://employees/device-1/chats/session-1?agentId=agent-1&mode=chat&audit=1&loginToken=login-1'
    ),
    {
      type: 'session',
      agentId: 'agent-1',
      sessionId: 'session-1',
      mode: 'chat',
      deviceId: 'device-1',
      workspaceId: null,
      audit: true,
      loginToken: 'login-1',
      followUp: null,
    }
  );
});

test('keeps scoped mobile chat collection routes as start targets', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://employees/device-1/chats'), {
    type: 'start',
    deviceId: 'device-1',
    mode: 'chat',
    workspaceId: null,
  });
});

test('preserves an explicit agent on scoped mobile chat collection routes', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://employees/device-1/chats?agentId=aglit-agle-agent'), {
    type: 'start',
    agentId: 'aglit-agle-agent',
    deviceId: 'device-1',
    mode: 'chat',
    workspaceId: null,
  });
});

test('uses root-agent when scoped session routes omit agentId', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://employees/device-1/chats/session-1'), {
    type: 'session',
    agentId: 'root-agent',
    sessionId: 'session-1',
    mode: null,
    deviceId: 'device-1',
    workspaceId: null,
    audit: false,
    loginToken: null,
    followUp: null,
  });
});

test('parses task notification targets without a chat session', () => {
  assert.deepEqual(
    parseDeepLink(
      'aglit-ai://dashboard?taskId=task-1&agentId=agent-1&deviceId=device-1&workspaceId=workspace-1'
    ),
    {
      type: 'task',
      taskId: 'task-1',
      agentId: 'agent-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
    }
  );
});

test('parses notification follow-up text for session launch', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://session/agent-1/session-1?followup=Show+proof'), {
    type: 'session',
    agentId: 'agent-1',
    sessionId: 'session-1',
    mode: null,
    deviceId: null,
    workspaceId: null,
    audit: false,
    loginToken: null,
    followUp: 'Show proof',
  });
});

test('decodes scoped mobile chat route path segments', () => {
  assert.deepEqual(parseDeepLink('aglit-ai://employees/device%201/chats/session%201'), {
    type: 'session',
    agentId: 'root-agent',
    sessionId: 'session 1',
    mode: null,
    deviceId: 'device 1',
    workspaceId: null,
    audit: false,
    loginToken: null,
    followUp: null,
  });
});

test('preserves explicit workspace scope and follow-up on employee session links', () => {
  const target = parseDeepLink(
    'aglit-ai://employees/device-1/chats/session-1?workspaceId=workspace-1&followup=Show+proof'
  );
  assert.equal(target?.type, 'session');
  if (target?.type !== 'session') assert.fail('Expected session target');
  assert.equal(target.workspaceId, 'workspace-1');
  assert.equal(target.followUp, 'Show proof');
});

test('rejects malformed employee routes', () => {
  assert.equal(parseDeepLink('aglit-ai://employees/device-1/tasks/session-1'), null);
  assert.equal(parseDeepLink('aglit-ai://employees/device%ZZ/chats/session-1'), null);
});
