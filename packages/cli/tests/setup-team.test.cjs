'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { confirmSetupTeam } = require('../src/setup-team.cjs');
const { createUi } = require('../src/ui.cjs');

const state = { email: 'owner@example.test', deviceId: 'demo-computer', teamRegistrationVersion: 1 };
const personal = { teamId: 'personal:owner', teamName: 'Personal Team', kind: 'personal', canManage: true, canManageDevices: true, agents: [] };
const demo = { teamId: 'demo', teamName: 'Demo Team', kind: 'team', canManage: true, canManageDevices: true, agents: [] };
const ineligible = { teamId: 'read-only', teamName: 'Read-only Team', canManage: false, canManageDevices: false, agents: [] };

test('interactive setup reports the current team without offering a team move', async () => {
  const calls = [];
  const assigned = { ...personal, agents: [{ deviceId: state.deviceId }] };
  const control = async (action, fields) => {
    calls.push([action, fields]);
    if (action === 'teams') return { teams: [demo, ineligible, assigned] };
    return { teamId: assigned.teamId, teamName: assigned.teamName };
  };
  const ui = { step: (_label, action) => action() };

  assert.deepEqual(await confirmSetupTeam(control, ui, state, true), {
    teamId: personal.teamId,
    teamName: personal.teamName,
  });
  assert.deepEqual(calls, [
    ['teams', undefined],
    ['register-team', {
      teamId: personal.teamId, sourceTeamId: personal.teamId,
      deviceId: state.deviceId, accountEmail: state.email,
    }],
  ]);
});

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
