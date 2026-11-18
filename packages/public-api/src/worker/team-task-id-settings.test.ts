import assert from 'node:assert/strict';
import test from 'node:test';
import type { DurableObjectState } from '@cloudflare/workers-types';
import type { TeamDefinition } from './team-access-catalog';
import { initialTeamPolicy, TeamAccessState, type TeamTaskIdSettings } from './team-access-state';

const email = 'manager@example.com';
const team: TeamDefinition = {
  teamId: 'example', teamName: 'Example', companyId: 'company', workspaceId: 'workspace',
  workspaceName: 'Example', managerName: 'Manager', managerEmail: email,
  deviceIds: ['device'], initialAdmins: [email],
};
const oldTaskId = '11111111-1111-4111-8111-111111111111';
const newTaskId = '22222222-2222-4222-8222-222222222222';

function createState(settings: TeamTaskIdSettings) {
  let records = new Map<string, unknown>([
    ['policy', initialTeamPolicy(team)],
    ['task-ids:v1', settings],
    ['task-id:v1:' + oldTaskId, { ticketId: 'TASK-7', ticketNumber: 7 }],
  ]);
  const storage = {
    async transaction<T>(run: (transaction: {
      get: (key: string) => Promise<unknown>;
      put: (key: string, value: unknown) => Promise<void>;
    }) => Promise<T>) {
      const pending = structuredClone(records);
      const result = await run({
        get: async key => structuredClone(pending.get(key)),
        put: async (key, value) => { pending.set(key, structuredClone(value)); },
      });
      records = pending;
      return result;
    },
  };
  return new TeamAccessState({ storage } as unknown as DurableObjectState);
}

test('legacy TASK default migrates once without renumbering or changing reservations', async () => {
  const state = createState({ prefix: 'TASK', nextNumber: 8, revision: 0 });
  const migrated = await state.taskIds(team, { action: 'read', email });
  assert.match(migrated.prefix, /^[A-Z]{4}$/);
  assert.notEqual(migrated.prefix, 'TASK');
  assert.equal(migrated.revision, 1);
  assert.equal(migrated.nextNumber, 8);
  assert.deepEqual(await state.taskIds(team, { action: 'read', email }), migrated);

  await assert.rejects(
    state.taskIds(team, { action: 'write', prefix: 'TEAM', expectedRevision: 0, email }),
    { status: 409 }
  );
  const existing = await state.taskIds(team, { action: 'reserve', taskId: oldTaskId, email });
  assert.equal(existing.ticketId, 'TASK-7');
  assert.equal(existing.ticketNumber, 7);
  assert.equal(existing.nextNumber, 8);

  const reserved = await state.taskIds(team, { action: 'reserve', taskId: newTaskId, email });
  assert.equal(reserved.ticketId, migrated.prefix + '-8');
  assert.equal(reserved.ticketNumber, 8);
  assert.equal(reserved.nextNumber, 9);
  assert.deepEqual(await state.taskIds(team, { action: 'reserve', taskId: newTaskId, email }), reserved);
  const saved = await state.taskIds(team, { action: 'write', prefix: 'TEAM', expectedRevision: 1, email });
  assert.deepEqual(saved, { prefix: 'TEAM', nextNumber: 9, revision: 2, canManage: true });
});

test('an administrator can explicitly retain TASK and it remains valid after migration', async () => {
  const state = createState({ prefix: 'TASK', nextNumber: 8, revision: 0 });
  const saved = await state.taskIds(team, { action: 'write', prefix: 'TASK', expectedRevision: 0, email });
  assert.deepEqual(saved, { prefix: 'TASK', nextNumber: 8, revision: 1, canManage: true });
  assert.deepEqual(await state.taskIds(team, { action: 'read', email }), saved);

  const custom = createState({ prefix: 'TASK', nextNumber: 8, revision: 9 });
  assert.deepEqual(await custom.taskIds(team, { action: 'read', email }), {
    prefix: 'TASK', nextNumber: 8, revision: 9, canManage: true,
  });
});
