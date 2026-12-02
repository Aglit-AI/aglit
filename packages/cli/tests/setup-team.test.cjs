'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { chooseSetupTeam } = require('../src/setup-team.cjs');
const { createUi } = require('../src/ui.cjs');

const state = { email: 'owner@example.test', deviceId: 'demo-computer', teamRegistrationVersion: 1 };
const personal = { teamId: 'personal:owner', teamName: 'Personal Team', kind: 'personal', canManage: true, canManageDevices: true, agents: [] };
const demo = { teamId: 'demo', teamName: 'Demo Team', kind: 'team', canManage: true, canManageDevices: true, agents: [] };
const ineligible = { teamId: 'read-only', teamName: 'Read-only Team', canManage: false, canManageDevices: false, agents: [] };

for (const selection of [personal, demo]) {
  test(`interactive setup can select ${selection.teamName} from signed-in memberships`, async () => {
    const control = async action => {
      assert.equal(action, 'teams');
      return { teams: [demo, ineligible, personal] };
    };
    const ui = await createUi(true, {
      intro() {},
      spinner: () => ({ start() {}, stop() {} }),
      log: { step() {} },
      isCancel: () => false,
      select: async prompt => {
        assert.equal(prompt.message, 'Team for this computer');
        assert.deepEqual(prompt.options.map(({ value, label }) => ({ value, label })), [
          { value: personal.teamId, label: 'Personal Team' },
          { value: demo.teamId, label: 'Demo Team' },
        ]);
        assert.equal(prompt.initialValue, personal.teamId);
        return selection.teamId;
      },
    });

    assert.deepEqual(await chooseSetupTeam(control, ui, state, true), {
      teamId: selection.teamId,
      personal: selection === personal,
      sourceTeamId: undefined,
      accountEmail: state.email,
      deviceId: state.deviceId,
    });
  });
}

test('interactive team listing shows signed-in team names alongside ids and roles', async () => {
  const notes = [];
  const ui = await createUi(true, { intro() {}, note: (...args) => notes.push(args) });
  ui.teams({ teams: [personal, demo, ineligible] });
  assert.deepEqual(notes, [[[
    'Personal Team (personal:owner)  Administrator',
    'Demo Team (demo)  Administrator',
    'Read-only Team (read-only)  Member',
  ].join('\n'), 'Your teams']]);
});
