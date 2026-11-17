const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(config, { deviceId = 'original-device', installedIdentity } = {}) {
  let current = config;
  const exports = {};
  const mocks = {
    '@aglit-ai/runtime-api/node/identity/installed-employee-identity': { employeeStoragePath: (...parts) => path.join(...parts), readInstalledEmployeeIdentity: () => installedIdentity },
    fs: { existsSync: () => true },
    path,
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': {},
    './remote-device-identity': {},
    '../provider/user-model-connections': {},
    '../task/task-definition-contract': {},
    '../../utils/path-manager': { PathManager: { getUserDataPath: () => '/qa' } },
    '../chat/chat-history-service': { readSessionConfig: () => current },
    '@aglit-ai/runtime-api/node/conversations/session-path-resolver': {},
  };
  const code = ts.transpileModule(fs.readFileSync(__dirname + '/notification-session-scope.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => {
    if (!(name in mocks)) throw Error('Unexpected dependency: ' + name);
    return mocks[name];
  }, process: { env: { AGLIT_REMOTE_ACCESS_DEVICE_ID: deviceId } } });
  return {
    scope: () => JSON.parse(JSON.stringify(exports.resolveNotificationSessionScope({ peek: () => null }, 'employee', 'chat'))),
    setConfig: value => { current = value; },
  };
}

test('desktop chat members receive attention without remote requester metadata', () => {
  const { scope } = fixture({ employeeId: 'employee', participantEmails: [' Member@example.com ', 'member@example.com', 'invalid'] });
  assert.deepEqual(scope(), { deviceId: 'original-device', allowedNotificationRecipientEmails: ['member@example.com'] });
});

test('desktop attention uses its original installation binding when no device environment variable exists', () => {
  const { scope } = fixture({ employeeId: 'employee', participantEmails: ['member@example.com'] }, {
    deviceId: null, installedIdentity: { deviceId: 'registered-desktop' },
  });
  assert.equal(scope().deviceId, 'registered-desktop');
});

test('a notification allowlist alone still cannot establish an audience without its requester', () => {
  const { scope } = fixture({ employeeId: 'employee', allowedNotificationRecipientEmails: ['unbound@example.com'] });
  assert.equal(scope().allowedNotificationRecipientEmails, undefined);
});

test('membership is reread after adding or removing a participant', () => {
  const f = fixture({ employeeId: 'employee', participantEmails: ['first@example.com'] });
  assert.deepEqual(f.scope().allowedNotificationRecipientEmails, ['first@example.com']);
  f.setConfig({ employeeId: 'employee', participantEmails: ['second@example.com'] });
  assert.deepEqual(f.scope().allowedNotificationRecipientEmails, ['second@example.com']);
});

test('requester and explicit members retain one normalized audience', () => {
  const { scope } = fixture({ employeeId: 'employee', requestedByEmail: 'owner@example.com', participantEmails: ['OWNER@example.com', 'member@example.com'] });
  assert.deepEqual(scope().allowedNotificationRecipientEmails, ['owner@example.com', 'member@example.com']);
});

test('a session bound to another employee cannot fan out to its listed members', () => {
  const { scope } = fixture({ employeeId: 'other', participantEmails: ['member@example.com'] });
  assert.deepEqual(scope(), { allowedNotificationRecipientEmails: [] });
});
