const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { transformSync } = require('esbuild');

const load = (file, imports) => {
  const module = { exports: {} };
  const source = transformSync(readFileSync(resolve(__dirname, file), 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code;
  new Function('module', 'exports', 'require', source)(module, module.exports, name => {
    if (Object.hasOwn(imports, name)) return imports[name];
    return require(name);
  });
  return module.exports;
};
const generatedTypes = require('@aglit-ai/types');
const types = {
  ...generatedTypes,
  ...load('../../types/src/chat-routes.ts', { './generated/runtime-api-types': generatedTypes }),
};
const links = load('../links/mobileDeepLinks.ts', {
  '../config/mobileAppIdentity': { MOBILE_DEEP_LINK_SCHEME: 'aglit-ai-staging' },
  '@aglit-ai/types': types,
});
const {
  dispatchMobileNotificationChatAction, prepareMobileNotificationChatRequest, readMobileNotificationAction,
} = load('./mobileNotificationTarget.ts', {
  '../links/mobileDeepLinks': links,
  '@aglit-ai/types': types,
});
const verifiedChat = {
  type: 'task_clarification_required',
  employeeId: 'employee',
  sessionId: 'chat',
  deviceId: 'verified-device',
};
const client = types.createRuntimeApiClient({ baseUrl: 'https://relay.invalid', context: 'remote' });
const { createPendingPhoneNotificationResponses, routeMobileNotificationResponse } = load('./mobileNotificationRuntime.ts', {});

test('dispatches phone and remote responses to their origin regardless of the current selection', async () => {
  const localResponse = { actionIdentifier: 'view_local_task', notification: { request: { identifier: 'phone-receipt', content: { data: { aglitLocalTask: true } } } } };
  const remoteResponse = { notification: { request: { content: { data: { encryptedPayload: 'envelope' } } } } };
  const events = [];
  const pending = createPendingPhoneNotificationResponses();
  const remote = async response => { assert.equal(response, remoteResponse); events.push('remote'); };
  const clearLocalResponse = async () => { events.push('clear'); };
  const starting = { remote, clearLocalResponse, deferLocal: pending.remember };
  await routeMobileNotificationResponse(localResponse, starting);
  await routeMobileNotificationResponse(localResponse, starting);
  await routeMobileNotificationResponse(remoteResponse, starting);
  assert.deepEqual(events, ['remote']);
  const runtime = {
    ...starting,
    local: async response => { assert.equal(response, localResponse); events.push('local'); return true; },
  };
  for (const response of pending.drain()) await routeMobileNotificationResponse(response, runtime);
  assert.deepEqual(events, ['remote', 'local', 'clear']);
  assert.deepEqual(pending.drain(), []);
});

test('replies to the signed chat without navigating, even with an old device link and a failed send', async () => {
  const action = readMobileNotificationAction({
    ...verifiedChat,
    deepLink: 'aglit-ai://devices/old-device/chats/old-chat',
  }, 'reply', ' My answer ');
  assert.equal(action.kind, 'reply');
  assert.equal(action.target.sessionId, 'chat');
  let sends = 0;
  await assert.rejects(() => dispatchMobileNotificationChatAction(
    action,
    () => assert.fail('Inline reply must not navigate'),
    async reply => {
      sends++;
      assert.equal(reply.target.deviceId, verifiedChat.deviceId);
      assert.equal(reply.target.sessionId, verifiedChat.sessionId);
      const request = prepareMobileNotificationChatRequest(client, reply);
      assert.equal(request.method, 'POST');
      assert.equal(request.url, 'https://relay.invalid/remote-access/api/chats/stream?deviceId=verified-device');
      assert.deepEqual(request.body, {
        employeeId: 'employee', sessionId: 'chat', query: 'My answer', message: 'My answer',
      });
      throw new Error('Offline');
    },
  ), /Offline/);
  assert.equal(sends, 1);
});

test('embedded chat and device cannot override signed identity', () => {
  const action = readMobileNotificationAction({
    ...verifiedChat,
    deepLink: 'aglit-ai://chats?employeeId=old-owner&sessionId=old-chat&deviceId=old-device&followup=wrong',
  }, 'view_notification');
  assert.equal(action.kind, 'open');
  assert.equal(action.target.sessionId, 'chat');
  assert.equal(action.target.employeeId, 'employee');
  assert.equal(action.target.deviceId, 'verified-device');
  assert.equal(action.followUp, null);
});

test('keeps audit and chat mode from a matching legacy link', () => {
  const action = readMobileNotificationAction({
    ...verifiedChat,
    deepLink: 'aglit-ai://session/employee/chat?mode=chat&audit=1',
  }, 'view_session');
  assert.equal(action.kind, 'open');
  assert.equal(action.target.mode, 'chat');
  assert.equal(action.target.audit, true);
});

test('opens an old notification from its link using the signed device and requires explicit reply IDs', () => {
  const notification = {
    type: 'session_completed', deviceId: 'verified-device',
    deepLink: 'aglit-ai://session/employee/chat?deviceId=old-device',
  };
  const action = readMobileNotificationAction(notification, 'view_notification');
  assert.equal(action.kind, 'open');
  assert.equal(action.target.sessionId, 'chat');
  assert.equal(action.target.deviceId, 'verified-device');
  assert.equal(readMobileNotificationAction(notification, 'reply', 'answer'), null);
  assert.equal(readMobileNotificationAction({ ...notification, deviceId: undefined }, 'view_notification'), null);
});

test('approval and rejection send the exact employee, chat and tool execution required by the API', () => {
  const notification = { ...verifiedChat, type: 'tool_approval_required', id: 'tool_execution' };
  for (const kind of ['approve', 'reject']) {
    const action = readMobileNotificationAction(notification, kind, 'No thanks');
    assert.equal(action.kind, kind);
    const request = prepareMobileNotificationChatRequest(client, action);
    assert.equal(request.url, 'https://relay.invalid/remote-access/api/tools/approval/tool_execution/' + kind + '?deviceId=verified-device');
    assert.deepEqual(request.body, {
      employeeId: 'employee', targetSessionId: 'chat',
      reason: kind === 'approve' ? 'Approved from mobile notification' : 'No thanks',
    });
    assert.equal(readMobileNotificationAction({ ...notification, sessionId: '' }, kind), null);
    assert.equal(readMobileNotificationAction({ ...notification, employeeId: undefined }, kind), null);
  }
});

test('canonical app links round trip through the generated matcher', () => {
  for (const employeeId of ['employee', 'employee with a space', 'employee+id']) {
    const target = { employeeId, deviceId: 'selected-device', sessionId: 'existing-chat' };
    const parsed = links.parseDeepLink(types.buildNativeChatSessionLink(target));
    assert.equal(parsed.type, 'session');
    for (const [key, value] of Object.entries(target)) assert.equal(parsed[key], value);
  }
});

test('iOS approvals with the native handoff stay in the notification and reject keeps text input', () => {
  const getApprovalActions = (platform, bridge) => {
    const categories = new Map();
    const { configureMobileNotificationSetup } = load('./mobileNotificationSetup.ts', {
      'react-native': { Platform: { OS: platform } },
      '../config/mobileAppConstants': { SharedKeychainModule: bridge },
      'expo-notifications': {
        setNotificationHandler() {}, setNotificationChannelAsync: async () => {},
        AndroidImportance: { DEFAULT: 3 },
      },
      './mobileNotificationCategories': {
        setMobileNotificationCategoryAsync: (id, actions) => { categories.set(id, actions); },
      },
      './mobileNotificationRuntime': load('./mobileNotificationRuntime.ts', {}),
      '../on-device-computer/taskNotifications': {},
    });
    configureMobileNotificationSetup();
    return categories.get('tool_approval');
  };
  const bridge = {
    pendingNotificationApprovals() {},
    notificationApprovalDeadline() {},
    finishNotificationApproval() {},
  };
  const [approve, reject] = getApprovalActions('ios', bridge);
  assert.equal(approve.options.opensAppToForeground, false);
  assert.equal(reject.options.opensAppToForeground, false);
  assert.equal(approve.options.isAuthenticationRequired, true);
  assert.equal(reject.textInput.submitButtonTitle, 'Reject');
  assert.ok(reject.textInput.placeholder);
  assert.ok(getApprovalActions('ios', {}).every(action => action.options.opensAppToForeground));
  assert.ok(getApprovalActions('android', bridge).every(action => action.options.opensAppToForeground));
});
