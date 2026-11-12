import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import { managementComponents } from '../../../../shared-ui/src/management/index';
import { teamManagementBrowser } from './browser';

test('team creation explicitly targets an owned Personal Team computer', async t => {
  const dom = new JSDOM('<main><div id="message"></div><div id="teams"></div><div id="team-title"></div><a id="team-back"></a><div id="team-breadcrumb-separator"></div></main>',
    { url: 'https://dev.aglit.ai' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  Object.assign(dom.window.HTMLDialogElement.prototype, { showModal() {}, close() {} });
  const globals = { window: dom.window, document, Document: dom.window.Document,
    fetch: async () => Response.json({ partial: false, teams: [
      { teamId: 'personal:own', teamName: 'Personal Team', canManageDevices: true, agents: [{ deviceId: 'demo-mac', name: 'Demo Mac' }], members: [] },
      { teamId: 'personal:shared', teamName: 'Shared computers', canManageDevices: false, agents: [{ deviceId: 'foreign', name: 'Foreign' }], members: [] },
      { teamId: 'other-team', teamName: 'Other Team', canManageDevices: true, agents: [{ deviceId: 'assigned', name: 'Already Assigned' }], members: [] },
    ] }) };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  }
  let resolveSelection!: (id: string) => void;
  const selection = new Promise<string>(resolve => { resolveSelection = resolve; });
  const calls: unknown[] = [];
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: null, select: resolveSelection, createTeam: async input => {
      calls.push(input);
      return 'new-demo-team';
    } }, createTeamAccessClient);
  document.querySelector<HTMLButtonElement>('.team-create')!.click();
  const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Managing computer"]');
  assert.ok(picker);
  assert.deepEqual([...picker.options].map(option => option.value), ['', 'demo-mac']);
  const name = document.querySelector<HTMLInputElement>('[aria-label="Team name"]')!;
  name.value = 'Demo Team';
  const form = name.form!;
  form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  assert.deepEqual(calls, []);
  picker.value = 'demo-mac';
  form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  assert.equal(await selection, 'new-demo-team');
  assert.deepEqual(calls, [{ name: 'Demo Team', deviceId: 'demo-mac', requestId: (calls[0] as { requestId: string }).requestId }]);
});
