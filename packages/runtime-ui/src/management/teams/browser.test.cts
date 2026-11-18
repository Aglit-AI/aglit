import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import { managementComponents } from '../../../../shared-ui/src/management/index';
import { teamManagementBrowser } from './browser';
import { DISCONNECTED_COMPUTER_WARNING, TEAM_PAIRING_REQUIRED_WARNING } from '../../utils/employeeConnectionError';

function browserFixture(t: TestContext, fetch: typeof globalThis.fetch) {
  const dom = new JSDOM('<main><div id="message"></div><div id="teams"></div><div id="team-title"></div><a id="team-back"></a><div id="team-breadcrumb-separator"></div></main>',
    { url: 'https://dev.aglit.ai' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  Object.assign(dom.window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new dom.window.Event('close')); },
  });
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
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: target.teamId, select() {} }, createTeamAccessClient);
  const transfer = document.querySelector<HTMLButtonElement>('.team-roster-heading button')!;
  assert.equal(transfer.textContent, 'Transfer');
  assert.equal(transfer.previousElementSibling?.textContent, 'AI Team');
  transfer.click();
  let dialog = document.querySelector('dialog')!;
  const picker = dialog.querySelector('select')!;
  const submit = dialog.querySelector<HTMLButtonElement>('[type=submit]')!;
  assert.equal(submit.disabled, true);
  picker.value = 'demo-windows';
  picker.dispatchEvent(new dom.window.Event('change'));
  assert.equal(submit.disabled, false);
  assert.match(dialog.textContent ?? '', /Demo Windows will leave Personal Team and join Demo Team/);
  dialog.querySelector<HTMLButtonElement>('[type=button]')!.click();
  assert.deepEqual(requests, []);
  await Promise.resolve();

  transfer.click();
  dialog = document.querySelector('dialog')!;
  dialog.querySelector('select')!.value = 'demo-windows';
  const form = dialog.querySelector('form')!;
  await form.onsubmit!.call(form, new dom.window.Event('submit', { cancelable: true }) as unknown as SubmitEvent);
  assert.deepEqual(requests, [{ action: 'move_device', sourceTeamId: 'personal:own', teamId: 'demo', deviceId: 'demo-windows' }]);
  assert.deepEqual([...document.querySelectorAll('.team-roster li')].map(item => item.textContent), ['Demo Windows']);
  assert.equal(document.querySelector('dialog'), null);
});

test('team pages paginate and open selected teams from the row', async t => {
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
  assert.match(details.querySelector('summary')!.textContent ?? '', /Team 8/);
  assert.equal(details.querySelector('summary a'), null);
  details.open = true;
  assert.deepEqual([...details.querySelectorAll('h3')].map(heading => heading.textContent), ['AI Team', 'Human Team']);
  assert.deepEqual([...details.querySelectorAll('li')].map(item => item.textContent), ['Demo AI', 'member@example.com']);
  assert.ok(details.querySelector('[role=switch]'));
  assert.doesNotMatch(details.textContent ?? '', /Manage team access/);
  details.querySelector('summary')!.click();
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
  assert.equal(dom.window.document.querySelector('.team-roster-heading button'), null);
});

test('team and roster warnings name one or more disconnected computers', async t => {
  const agents = [{ deviceId: '1', name: 'Eglit' }, { deviceId: '2', name: 'Agle' }, { deviceId: '3', name: 'Milly' }];
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams: [
    { teamId: 'demo', teamName: 'Demo Team', agents, members: [] },
  ] }));
  const { document } = dom.window;
  const disconnected = new Set(['1']);
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: null, select() {},
      connectionWarning: id => disconnected.has(id) ? DISCONNECTED_COMPUTER_WARNING : undefined,
    }, createTeamAccessClient);
  const badge = document.querySelector<HTMLElement>('summary .team-connection-warning')!;
  assert.equal(badge.title, 'Eglit is disconnected.');
  assert.equal(document.querySelector<HTMLElement>('li .team-connection-warning')!.title, 'Eglit is disconnected.');
  disconnected.add('2');
  document.dispatchEvent(new dom.window.Event('aglit:team-connection-status'));
  assert.equal(badge.title, 'Eglit and Agle are disconnected.');
  disconnected.add('3');
  document.dispatchEvent(new dom.window.Event('aglit:team-connection-status'));
  assert.equal(badge.getAttribute('aria-label'), 'Eglit, Agle, and Milly are disconnected.');
});

test('the team 2FA action only appears when a computer needs browser verification', async t => {
  const team = { teamId: 'demo', teamName: 'Demo Team', canManage: true, members: [],
    agents: [{ deviceId: 'computer', name: 'Agle' }] };
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams: [team] }));
  const { document } = dom.window;
  let warning: string | undefined;
  const connected: string[] = [];
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: 'demo', select() {}, connect: id => { connected.push(id); },
      connectionWarning: () => warning }, createTeamAccessClient);
  const button = document.querySelector<HTMLButtonElement>('.team-pairing-action')!;
  const setWarning = (value?: string) => {
    warning = value;
    document.dispatchEvent(new dom.window.Event('aglit:team-connection-status'));
  };
  assert.equal(button.hidden, true);
  setWarning(DISCONNECTED_COMPUTER_WARNING);
  assert.equal(button.hidden, true);
  setWarning(TEAM_PAIRING_REQUIRED_WARNING);
  assert.equal(button.hidden, false);
  assert.match(button.textContent!, /Complete 2FA to Access this Team/);
  assert.equal(button.querySelector('.team-connection-warning')?.textContent, '!');
  button.click();
  assert.deepEqual(connected, ['demo']);
  setWarning();
  assert.equal(button.hidden, true);
});

test('team verification refreshes the password list and preserves its selected tab', async t => {
  const team = { teamId: 'demo', teamName: 'Demo Team', canManage: true, members: [],
    agents: [{ deviceId: 'computer', name: 'Agle' }] };
  const dom = browserFixture(t, async () => Response.json({ partial: false, teams: [team] }));
  const { document } = dom.window;
  let pairingRequired = true;
  let mounted = 0;
  let refreshed!: () => void;
  const afterVerification = new Promise<void>(resolve => { refreshed = resolve; });
  await teamManagementBrowser(managementComponents, document, () => ({}), '/api/team/access',
    () => true, undefined, { selected: 'demo', select() {}, connect() {},
      connectionWarning: () => pairingRequired ? TEAM_PAIRING_REQUIRED_WARNING : undefined,
      mountPasswords() {
        if (++mounted === 2) queueMicrotask(refreshed);
        return { clear() {} };
      },
    }, createTeamAccessClient);
  document.querySelector<HTMLButtonElement>('#team-tab-passwords')!.click();
  const pairing = document.querySelector<HTMLButtonElement>('.team-pairing-action')!;
  assert.equal(pairing.hidden, false);
  assert.ok(pairing.compareDocumentPosition(document.querySelector('[role=tablist]')!) &
    dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  pairingRequired = false;
  dom.window.dispatchEvent(new dom.window.Event('aglit:team-device-verified'));
  await afterVerification;
  assert.equal(document.querySelector('#team-tab-passwords')?.getAttribute('aria-selected'), 'true');
  assert.equal(document.querySelector<HTMLButtonElement>('.team-pairing-action')?.hidden, true);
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
