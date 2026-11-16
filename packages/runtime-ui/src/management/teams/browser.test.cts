import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import { managementComponents } from '../../../../shared-ui/src/management/index';
import { teamManagementBrowser } from './browser';

function browserFixture(t: TestContext, fetch: typeof globalThis.fetch) {
  const dom = new JSDOM('<main><div id="message"></div><div id="teams"></div><div id="team-title"></div><a id="team-back"></a><div id="team-breadcrumb-separator"></div></main>',
    { url: 'https://dev.aglit.ai' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  Object.assign(dom.window.HTMLDialogElement.prototype, { showModal() {}, close() {} });
  const globals = { window: dom.window, document, Document: dom.window.Document, fetch };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  }
  return dom;
}

test('team creation explicitly targets an owned Personal Team computer', async t => {
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams: [
      { teamId: 'personal:own', teamName: 'Personal Team', canManageDevices: true, agents: [{ deviceId: 'demo-mac', name: 'Demo Mac' }], members: [] },
      { teamId: 'personal:shared', teamName: 'Shared computers', canManageDevices: false, agents: [{ deviceId: 'foreign', name: 'Foreign' }], members: [] },
      { teamId: 'other-team', teamName: 'Other Team', canManageDevices: true, agents: [{ deviceId: 'assigned', name: 'Already Assigned' }], members: [] },
    ] }));
  const { document } = dom.window;
  let resolveSelection!: (id: string) => void;
  const selection = new Promise<string>(resolve => { resolveSelection = resolve; });
  const calls: unknown[] = [];
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: null, select: id => { if (id) resolveSelection(id); }, createTeam: async input => {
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

test('moving a computer uses its displayed source and refreshes the destination after confirmation', async t => {
  const source = { teamId: 'personal:own', teamName: 'Personal Team', canManage: true, canManageDevices: true, agents: [{ deviceId: 'demo-windows', name: 'Demo Windows' }], members: [] };
  const target = { teamId: 'demo', teamName: 'Demo Team', canManage: true, canManageDevices: true, agents: [] as typeof source.agents, members: [] };
  const requests: unknown[] = [];
  const dom = browserFixture(t, async (_url, options) => {
    if (options?.method === 'POST') {
      requests.push(JSON.parse(String(options.body)));
      target.agents.push(...source.agents.splice(0));
      return Response.json(target);
    }
    return Response.json({ partial: false, teams: [source, target] });
  });
  const { document } = dom.window;
  let confirmed = false;
  const management: typeof managementComponents = () => ({
    ...managementComponents(),
    confirmDialog: async (_title, content) => {
      assert.match(content.textContent ?? '', /Demo Windows will leave Personal Team and join Demo Team/);
      return confirmed;
    },
  });
  await teamManagementBrowser(management, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: target.teamId, select() {} }, createTeamAccessClient);
  const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Computer to move"]')!;
  const move = [...document.querySelectorAll('button')].find(button => button.textContent === 'Move computer here')!;
  assert.equal(move.disabled, true);
  picker.value = '0';
  picker.dispatchEvent(new dom.window.Event('change'));
  const click = () => move.onclick!.call(move, new dom.window.MouseEvent('click') as unknown as Parameters<NonNullable<typeof move.onclick>>[0]);
  await click();
  assert.deepEqual(requests, []);
  confirmed = true;
  await click();
  assert.deepEqual(requests, [{ action: 'move_device', sourceTeamId: 'personal:own', teamId: 'demo', deviceId: 'demo-windows' }]);
  assert.match(document.querySelector('#teams')!.textContent ?? '', /AI TeamDemo Windows/);
  assert.equal(document.querySelector('select[aria-label="Computer to move"]'), null);
});

test('team pages stay separate from expanded rosters and the edit link', async t => {
  const teams = Array.from({ length: 9 }, (_, index) => ({
    teamId: 'team-' + index, teamName: 'Team ' + index,
    agents: [{ deviceId: 'computer', name: 'Demo AI' }],
    members: [{ email: 'member@example.com', status: 'accepted' }, { email: 'pending@example.com', status: 'pending' }],
  }));
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams }));
  const { document } = dom.window;
  let selected: string | null = null;
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected, select: id => { selected = id; } }, createTeamAccessClient);
  assert.equal(document.querySelectorAll('.team-list details:not([hidden])').length, 8);
  const next = document.querySelector<HTMLButtonElement>('[aria-label="Team pages"] button:last-child')!;
  next.click();
  const details = document.querySelector<HTMLDetailsElement>('.team-list details:not([hidden])')!;
  assert.match(details.querySelector('summary')!.textContent ?? '', /Team 8\(Edit\)/);
  details.open = true;
  assert.deepEqual([...details.querySelectorAll('h3')].map(heading => heading.textContent), ['AI Team', 'Human Team']);
  assert.deepEqual([...details.querySelectorAll('li')].map(item => item.textContent), ['Demo AI', 'member@example.com']);
  assert.ok(details.querySelector('[role=switch]'));
  assert.doesNotMatch(details.textContent ?? '', /Manage team access/);
  details.querySelector<HTMLAnchorElement>('summary a')!.click();
  assert.equal(selected, 'team-8');
});

test('members cannot move AI employees even when device permission is present', async t => {
  const teams = [
    { teamId: 'source', teamName: 'Source', canManage: true, canManageDevices: true, agents: [{ deviceId: 'computer', name: 'Demo AI' }], members: [] },
    { teamId: 'target', teamName: 'Target', canManage: false, canManageDevices: true, agents: [], members: [] },
  ];
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams }));
  await teamManagementBrowser(managementComponents, dom.window.document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: 'target', select() {} }, createTeamAccessClient);
  assert.equal(dom.window.document.querySelector('[aria-label="Computer to move"]'), null);
});

test('collapsed teams show the shared password count and Team Edit uses the same list', async t => {
  const team = { teamId: 'team', teamName: 'Release Team', canManage: true, members: [], agents: [] };
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams: [team] }));
  const { document } = dom.window;
  const mounts: Array<{ teamId: string; host: HTMLElement }> = [];
  const open = (selected: string | null) => teamManagementBrowser(managementComponents, document,
    () => ({}), '/api/team/access', () => true, undefined, {
      selected, select() {},
      mountPasswords(host, currentTeam, _signal, onCount) {
        mounts.push({ teamId: currentTeam.teamId, host });
        queueMicrotask(() => onCount(2, false));
        return { clear() {} };
      },
    }, createTeamAccessClient);

  await open(null);
  const details = document.querySelector('details')!;
  assert.equal(details.open, false);
  assert.match(details.querySelector('summary')!.textContent!, /2 shared passwords/);
  assert.equal(mounts[0].teamId, team.teamId);
  assert.equal(details.contains(mounts[0].host), true);
  await open(team.teamId);
  assert.equal(mounts[1].teamId, team.teamId);
  assert.equal(document.querySelector('.access-team')!.contains(mounts[1].host), true);
});
