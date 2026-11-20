
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), Module = require('node:module'), ts = require('typescript');

const account = (id, provider = 'codex') => ({
  id, kind: 'local', available: true, models: [{ id: provider + '-model', provider }],
  account_key: require('node:crypto').createHash('sha256').update(id).digest('hex'),
});

test('local and peer catalog reads discover accounts without altering team membership', async () => {
  const filename = require.resolve('./user-model-connections.ts');
  for (const remote of [false, true]) {

    const local = account('local:codex'), custom = account('local:custom:api', 'custom');
    class SystemSettingsService {}
    class ModelConnectionService { constructor(deps) { this.local = deps.local; } }
    const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
    loaded.require = name => {
      if (name === './consumer-voice-connections') return { restoreConsumerVoiceAccounts: async () => {} };
      if (name === 'tsyringe') return { container: { resolve: token => token === SystemSettingsService
        ? { getSettings: async () => ({ providerSettings: { customEndpoints: [] } }) }
        : { getInstalledEmployeeScope: async () => ({ employeeId: 'employee' }), getAgent: async () => ({ name: 'Employee' }) } } };
      if (name === '../system-settings-service') return { SystemSettingsService };
      if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'original-device' };
      if (name === './custom-model-connections') return { customModelConnections: async () => [custom] };
      if (name.endsWith('/model-connection-service')) return { ModelConnectionService };
      if (name.endsWith('/local-model-connections')) return { readLocalModelConnections: async () => [local] };
      if (name === './team-model-account-pool') return {
        migrateTeamAccountPool: async () => {},
      };
      if (name === '../user/account-server-service') return { currentApplicationAuthorization: async () => ({
        token: 'fixture-only', session: { user: { id: 'owner', email: 'owner@example.test' }, sessionId: 'session', tokens: { accessToken: 'fixture-only' } },
      }) };
      return {};
    };
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText, filename);
    const service = await loaded.exports.userModelConnections({}, remote ? 'owner@example.test' : undefined);
    assert.deepEqual(await service.local(), [local, custom]);
  }
});
