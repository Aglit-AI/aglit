import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { AccountTeamDirectory, personalTeamId } from './account-team-directory';
import type { TeamDefinition } from './team-access-catalog-shared';

test('registration and team moves keep one current roster and reject stale or foreign writes', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const storage = {
    sql: {
      exec(query: string, ...args: SQLInputValue[]) {
        const statement = db.prepare(query);
        return statement.columns().length ? statement.all(...args) : (statement.run(...args), []);
      },
    },
    transactionSync<T>(run: () => T): T {
      db.exec('BEGIN');
      try {
        const result = run();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const directory = new AccountTeamDirectory({ storage } as unknown as DurableObjectState);
  const actor = { userId: 'owner', email: 'owner@example.com' };
  const personal = personalTeamId(actor.userId);
  const register = (deviceId: string) => directory.run({ action: 'register_personal', actor, device: { deviceId, deviceName: 'Computer ' + deviceId } });
  await register('manager');
  const [defaultTeam] = await register('computer');
  assert.equal(defaultTeam.teamId, personal);
  assert.deepEqual(defaultTeam.deviceIds, ['manager', 'computer']);
  const demo: TeamDefinition = {
    kind: 'managed', ownerUserId: actor.userId, companyId: 'account:owner',
    teamId: 'demo', teamName: 'Demo Team', managerDeviceId: 'manager',
    managerName: 'Manager', managerEmail: actor.email, deviceIds: ['manager'], initialAdmins: [actor.email],
  };
  await directory.run({ action: 'save', actor, requestId: 'setup', team: demo });
  const move = { action: 'move_device' as const, actor, sourceTeamId: personal,
    teamId: demo.teamId, deviceId: 'computer', employeeId: 'computer-employee' };
  assert.deepEqual(await directory.run({ ...move, actor: { ...actor, userId: 'foreign' } }), []);
  const [destination] = await directory.run(move);
  assert.deepEqual(destination.deviceIds, ['manager', 'computer']);
  assert.equal(destination.deviceNames?.computer, 'Computer computer');
  assert.equal(destination.deviceEmployeeIds?.computer, 'computer-employee');
  assert.deepEqual(await directory.run(move), []);
  const [source] = await register('computer');
  assert.deepEqual(source.deviceIds, []);
  assert.equal(source.deviceNames?.computer, undefined);
  assert.deepEqual((await directory.run({ action: 'device', deviceId: 'computer' })).map(team => team.teamId), ['demo']);
  assert.deepEqual(await directory.run({ ...move, teamId: personal, sourceTeamId: demo.teamId, deviceId: 'manager' }), []);
  const [returned] = await directory.run({ ...move, teamId: personal, sourceTeamId: demo.teamId });
  assert.deepEqual(returned.deviceIds, ['computer']);
  assert.deepEqual((await directory.run({ action: 'device', deviceId: 'computer' })).map(team => team.teamId), [personal]);
});
