const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const page = fs.readFileSync(`${__dirname}/../pages/NewChatPage.tsx`, 'utf8');
const compile = text => ts.transpileModule(text, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
} }).outputText;
const exported = {};
vm.runInNewContext(compile(fs.readFileSync(`${__dirname}/remoteAssistantReadiness.ts`, 'utf8')),
  { exports: exported });
const context = { deviceId: 'original-device', authenticatedEmail: 'owner@example.com', resolvedEmployeeId: 'root-agent' };

test('only the current authenticated endpoint resolves an assistant', () => {
  const input = { authReady: true, deviceId: 'original-device', context };
  assert.equal(exported.resolvedRemoteAssistantId(input), 'root-agent');
  for (const change of [{ authReady: false }, { deviceId: 'other-device' }, { context: null },
    { context: { ...context, authenticatedEmail: '' } }, { context: { ...context, resolvedEmployeeId: '' } }]) {
    assert.equal(exported.resolvedRemoteAssistantId({ ...input, ...change }), null);
  }
});

test('actual new-chat initialization accepts loaded endpoint root and retains unresolved guard', async () => {
  const start = page.indexOf('  const createSession = React.useCallback(');
  const end = page.indexOf('  const buildAttachmentPayloadFromPending', start);
  assert(start > 0 && end > start);
  for (const ready of [false, true]) {
    const requests = [];
    const scope = {
      React: { useCallback: fn => fn }, endpointRootAssistantReady: ready,
      ensureRemoteScopedSession: async () => {}, isRemoteScopedLocation: () => true,
      isDefaultSelectedWorkspace: false, ROOT_EMPLOYEE_ID: 'root-agent',
      sessionLaunchEmployeeId: 'root-agent', workspaceLaunchEmployeeId: ready ? 'root-agent' : null,
      writeDevNewChatDebug() {}, effectiveRemoteWorkspaceTaskScopeId: null, selectedWorkspace: {},
      console: { log() {} }, createdSessionEmployeeIdsRef: { current: {} },
      normalizeSessionEmployeeId: value => value || null,
      runtimeAPI: { getContext: () => 'remote', initSession: async input => {
        requests.push(input); return { success: true, sessionId: 'local-fixture-chat', employeeId: 'root-agent' };
      } },
    };
    const createSession = vm.runInNewContext(compile(page.slice(start, end)) + '\ncreateSession;', scope);
    if (!ready) {
      await assert.rejects(createSession(), /assistant is still loading/);
      assert.equal(requests.length, 0);
    } else {
      assert.equal(await createSession(), 'local-fixture-chat');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].employeeId, 'root-agent');
      assert.equal(requests[0].userInitiated, true);
      assert.equal(requests[0].autoApproveTools, false);
    }
  }
});

test('actual metadata effect waits for endpoint resolution instead of requesting stale employee agent', async () => {
  const start = page.indexOf('  React.useEffect(() => {', page.indexOf('const endpointRootAssistantReady'));
  const end = page.indexOf('  const workspaceAgents', start);
  assert(start > 0 && end > start);
  for (const [endpointAssistantId, primaryAssistantId, expected] of [
    [null, 'stale-employee-agent', 0], ['root-agent', 'stale-employee-agent', 0], ['root-agent', 'root-agent', 1],
  ]) {
    const requests = [];
    let metadata;
    vm.runInNewContext(compile(page.slice(start, end)), {
      React: { useEffect: fn => fn() }, endpointAssistantId, primaryAssistantId,
      isRemoteScopedLocation: () => true, isDefaultSelectedWorkspace: false, selectedWorkspace: { id: 'employee' },
      setRemotePrimaryAssistant: value => { metadata = value; }, console,
      runtimeAPI: { getAgent: async id => { requests.push(id); return { id }; } },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, expected);
    assert.equal(metadata?.id ?? null, expected ? 'root-agent' : null);
  }
});
