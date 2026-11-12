import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import { AccountTeamDirectory, personalTeamId } from './account-team-directory';
import type { TeamDefinition } from './team-access-catalog-shared';
import { teamManagementApp } from './team-management-worker';

function directoryFixture(t: TestContext) {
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
  return new AccountTeamDirectory({ storage } as unknown as DurableObjectState);
}

test('registration and team moves keep one current roster and reject stale or foreign writes', async t => {
  const directory = directoryFixture(t);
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
  const setup = { action: 'save' as const, actor, requestId: 'setup', team: demo, requirePersonal: true };
  await directory.run(setup);
  await directory.run(setup);
  await assert.rejects(directory.run({ ...setup, requestId: 'stale-setup', team: { ...demo, teamId: 'another-team', teamName: 'Another team' } }),
    /no longer assigned to Personal Team/);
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

test('Teams HTTP move validates the owner, origin and both administrators before changing rosters', async t => {
  const directory = directoryFixture(t);
  const actor = { userId: 'owner', email: 'owner@example.com' };
  const personal = personalTeamId(actor.userId);
  const deviceId = 'computer', targetTeamId = 'demo';
  for (const id of ['manager', deviceId]) await directory.run({
    action: 'register_personal', actor, device: { deviceId: id, deviceName: id },
  });
  const demo: TeamDefinition = {
    kind: 'managed', ownerUserId: actor.userId, companyId: 'account:owner', teamId: targetTeamId,
    teamName: 'Demo Team', managerDeviceId: 'manager', managerName: 'Manager', managerEmail: actor.email,
    deviceIds: ['manager'], initialAdmins: [actor.email],
  };
  await directory.run({ action: 'save', actor, requestId: 'setup', team: demo });

  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
  const identity = { deviceId, ownerUserId: actor.userId, enabled: true, publicKey: key.export({ type: 'spki', format: 'pem' }),
    publicKeyFingerprint: createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') };
  const administrators = new Set([personal, targetTeamId]);
  const env = {
    SCOPED_REMOTE_DEVICES: { get: async (storageKey: string) => storageKey.endsWith(':' + deviceId) ? identity : null },
    TEAM_ACCESS_STATE: { idFromName: (name: string) => name, get: () => ({
      directory: directory.run.bind(directory),
      fetch: async (_url: string, options: RequestInit) => {
        const { team, operation } = JSON.parse(String(options.body));
        assert.equal(operation.email, actor.email);
        return Response.json({ canManage: administrators.has(team.teamId), members: [] });
      },
    }) },
    USER_TUNNELS: { get: async () => ({ devices: [{ deviceId, agentEmailBoxes: [{ employeeId: 'computer-employee' }] }] }) },
  };
  const app = new Hono<{ Variables: { authContext: unknown } }>();
  let signedIn = false;
  app.use('*', async (c, next) => {
    if (signedIn) {
      const principal = { id: actor.userId, email: actor.email };
      c.set('authContext', { source: 'session', actor: principal, subject: principal, isImpersonating: false });
    }
    await next();
  });
  app.route('/', teamManagementApp);
  const origin = 'https://console.test';
  const body = { action: 'move_device', sourceTeamId: personal, teamId: targetTeamId, deviceId };
  const request = (input = body, from = origin) => app.request(origin + '/api/team/access',
    { method: 'POST', headers: { Origin: from, 'content-type': 'application/json' }, body: JSON.stringify(input) }, env);
  assert.equal((await request()).status, 401);
  signedIn = true;
  assert.equal((await request(body, 'https://elsewhere.test')).status, 403);
  assert.equal((await request({ ...body, deviceId: 'unregistered' })).status, 403);
  assert.equal((await request({ ...body, ...{ employeeId: 'untrusted' } })).status, 400);
  administrators.delete(personal);
  assert.equal((await request()).status, 403);
  administrators.add(personal);
  administrators.delete(targetTeamId);
  assert.equal((await request()).status, 403);
  administrators.add(targetTeamId);
  assert.equal((await directory.run({ action: 'device', deviceId }))[0].teamId, personal);
  const moved = await request();
  assert.equal(moved.status, 200);
  assert.deepEqual((await moved.json()).agents.map((agent: { deviceId: string }) => agent.deviceId), ['manager', deviceId]);
  assert.equal((await directory.run({ action: 'device', deviceId }))[0].deviceEmployeeIds?.[deviceId], 'computer-employee');
  assert.equal((await request()).status, 409);
});
