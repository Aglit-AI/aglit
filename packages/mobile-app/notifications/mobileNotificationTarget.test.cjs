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
const { parseDeepLink } = load('../links/mobileDeepLinks.ts', {
  '../config/mobileAppIdentity': { MOBILE_DEEP_LINK_SCHEME: 'aglit-ai-staging' },
});
const { buildMobileNotificationResponseDeepLink } = load('./mobileNotificationTarget.ts', {
  '../links/mobileDeepLinks': { parseDeepLink },
});
const verifiedChat = {
  type: 'task_clarification_required',
  employeeId: 'employee',
  sessionId: 'chat',
  deviceId: 'verified-device',
};

test('reply opens the employee chat from verified IDs even with an old device URL', () => {
  const href = buildMobileNotificationResponseDeepLink({
    ...verifiedChat,
    deepLink: 'aglit-ai://devices/old-device/chats/old-chat',
  }, 'reply');
  assert.equal(href, 'aglit-ai://employees/employee/chats/chat?deviceId=verified-device');
  assert.equal(parseDeepLink(href).sessionId, verifiedChat.sessionId);
});

test('embedded chat and device cannot override verified identity', () => {
  const href = buildMobileNotificationResponseDeepLink({
    ...verifiedChat,
    deepLink: 'aglit-ai://employees/old-owner/chats/old-chat?deviceId=old-device&followup=wrong',
  });
  const target = parseDeepLink(href);
  assert.equal(target.sessionId, verifiedChat.sessionId);
  assert.equal(target.employeeId, verifiedChat.employeeId);
  assert.equal(target.deviceId, verifiedChat.deviceId);
  assert.equal(target.followUp, null);
});

test('retains the audit and chat mode for a link to the verified chat', () => {
  const href = buildMobileNotificationResponseDeepLink({
    ...verifiedChat,
    deepLink: 'aglit-ai://session/employee/chat?mode=chat&audit=1',
  }, 'view_session');
  assert.equal(parseDeepLink(href).mode, 'chat');
  assert.equal(parseDeepLink(href).audit, true);
});
