'use strict';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unused.invalid/' });
global.window = dom.window; global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { render, fireEvent, screen, waitFor, cleanup } = require('@testing-library/react');
let devices = [], requests = [], results = [];
const filename = path.join(__dirname, 'EquipmentRestartButton.tsx');
const exportsObject = {};
const dependencies = {
  react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
  'lucide-react': { RotateCw: () => null },
  '../../../stores/remoteBootstrapStore': { useRemoteBootstrapStore: select => select({ remoteHeaderDevices: devices }) },
  '../../../hooks/useToolsAPI': { executeTool: async options => { requests.push(options); return results.shift(); } },
};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  fileName: filename,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, { exports: exportsObject, crypto: global.crypto, require: name => dependencies[name] }, { filename });
const { EquipmentRestartButton, selectRecoverySource } = exportsObject;
const device = (id, team = 'squad', healthy = true) => ({
  deviceId: id, deviceName: id, employeeTeam: { id: team, name: team, role: 'IC' },
  vmRecovery: { employeeId: id + '-employee', agentId: id + '-agent', pollIntervalSeconds: 60 }, isHealthy: healthy,
});
test.afterEach(() => { cleanup(); devices = []; requests = []; results = []; });
test('offline Equipment restart routes through a serving same-team peer using p1_employee', async () => {
  const target = device('offline', 'squad', false);
  devices = [target, device('outsider', 'other'), device('peer')];
  results = [{ success: true, data: { status: 'queued' } }];
  render(React.createElement(EquipmentRestartButton, { device: target }));
  fireEvent.click(screen.getByRole('button', { name: 'Restart VM' }));
  await waitFor(() => assert.match(screen.getByRole('status').textContent, /host checks every minute/));
  assert.equal(requests.length, 1);
  const call = requests[0];
  assert.equal(call.toolName, 'p1_employee'); assert.equal(call.deviceId, 'peer');
  assert.equal(call.agentId, 'peer-agent'); assert.equal(call.args.action, 'restart_vm');
  assert.equal(call.args.employee_id, 'offline-employee');
  assert.ok(call.args.request_id);
  assert.equal(call.userHidden, false); assert.equal(call.userInitiated, true);
  assert.equal(screen.getByRole('button').disabled, true);
});
test('source selection denies other teams/disabled/offline peers and hides non-VM equipment', () => {
  const target = device('target', 'squad', false);
  const disabled = { ...device('disabled'), enabled: false };
  assert.equal(selectRecoverySource(target, [device('other', 'other'), disabled, target]), undefined);
  devices = [device('other', 'other')];
  const rendered = render(React.createElement(EquipmentRestartButton, { device: target }));
  assert.equal(screen.getByRole('button').disabled, true);
  rendered.rerender(React.createElement(EquipmentRestartButton, { device: { ...target, vmRecovery: undefined } }));
  assert.equal(screen.queryByRole('button'), null);
});
test('a serving same-team physical employee can request recovery for a VM', async () => {
  const target = device('target', 'squad', false);
  const host = { ...device('host'), vmRecovery: undefined, managedWorkspaces: [{ primaryAssistantAgentId: 'host-agent' }] };
  devices = [host]; results = [{ success: true, data: { status: 'queued' } }];
  render(React.createElement(EquipmentRestartButton, { device: target }));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => assert.equal(requests.length, 1));
  assert.equal(requests[0].deviceId, 'host'); assert.equal(requests[0].agentId, 'host-agent');
});
test('uncertain errors preserve request identifier on retry', async () => {
  const target = device('target', 'squad', false); devices = [device('peer')];
  results = [{ success: false, error: 'Lost response' }, { success: true, data: { status: 'queued' } }];
  render(React.createElement(EquipmentRestartButton, { device: target }));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Lost response'));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => assert.equal(requests.length, 2));
  assert.equal(requests[0].args.request_id, requests[1].args.request_id);
});
test('deferred approval remains outstanding without duplicate request or false restart claim', async () => {
  const target = device('target', 'squad', false); devices = [device('peer')];
  results = [{ deferred: true, success: false }];
  render(React.createElement(EquipmentRestartButton, { device: target }));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => assert.match(screen.getByRole('status').textContent, /awaiting approval/));
  fireEvent.click(screen.getByRole('button'));
  assert.equal(requests.length, 1);
  assert.equal(screen.getByRole('button').disabled, true);
});
test('switching equipment clears prior queued state', async () => {
  devices = [device('peer')]; results = [{ success: true, data: { status: 'queued' } }];
  const rendered = render(React.createElement(EquipmentRestartButton, { device: device('target', 'squad', false) }));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => assert.equal(screen.getByRole('button').disabled, true));
  rendered.rerender(React.createElement(EquipmentRestartButton, { device: device('new-target', 'squad', false) }));
  await waitFor(() => assert.equal(screen.getByRole('button').disabled, false));
});
