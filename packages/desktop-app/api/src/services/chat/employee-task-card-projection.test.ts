import { loadEmployeeTaskCards, projectEmployeeTaskCards } from './employee-task-card-projection';
import type { EmployeeTaskReference } from '../devices/employee-task-dispatch';

const taskId = `et-${'a'.repeat(40)}`;
const scope = {
  agentId: 'agle-agent',
  sessionId: 'manager-session',
  workspaceId: 'workspace',
  deviceId: 'agle-device',
};
const assignments = [
  { employeeId: 'agle', agentId: 'agle-agent', primaryLaptopDeviceId: 'agle-device' },
  {
    employeeId: 'miki',
    agentId: 'miki-agent',
    primaryLaptopDeviceId: 'miki-device',
    managerEmployeeId: 'agle',
  },
] as any;
const reference: EmployeeTaskReference = {
  delegation: {
    version: 1,
    managerEmployeeId: 'agle',
    employeeId: 'miki',
    sourceDeviceId: 'agle-device',
    targetDeviceId: 'miki-device',
    workspaceId: 'workspace',
    agentId: 'miki-agent',
    originSessionId: 'manager-session',
    employeeTaskId: taskId,
    requestId: 'creation-request',
  },
  parentTaskId: 'manager-task',
  employeeDisplayName: 'Miki',
  createdAt: '2026-09-09T00:00:00Z',
  updatedAt: '2026-09-09T00:01:00Z',
  handoff: {
    employee_id: 'miki',
    employee_name: 'Miki',
    task_id: taskId,
    task_name: 'Keep employee identity visible',
    admission_status: 'queued',
    start_criteria: 'Awaiting provider attachment',
  },
};

it('projects a real receipt without any timeline execution and keeps creation time across updates', () => {
  const first = projectEmployeeTaskCards([reference], scope, assignments);
  const updated = {
    ...reference,
    updatedAt: '2026-09-09T01:00:00Z',
    handoff: { ...reference.handoff!, admission_status: 'running' as const },
  };
  const next = projectEmployeeTaskCards([reference, updated], scope, assignments);
  expect(first).toHaveLength(1);
  expect(next).toHaveLength(1);
  expect(next[0].handoff.admission_status).toBe('running');
  expect(next[0].createdAt).toBe(first[0].createdAt);
  expect(next[0].handoff.task_id).toBe(first[0].handoff.task_id);
});

it.each([
  'originSessionId',
  'workspaceId',
  'sourceDeviceId',
  'targetDeviceId',
  'managerEmployeeId',
  'employeeId',
  'agentId',
])('rejects a receipt with mismatched %s', field => {
  const foreign = { ...reference, delegation: { ...reference.delegation, [field]: 'foreign' } };
  expect(projectEmployeeTaskCards([foreign], scope, assignments)).toEqual([]);
});

it('denies an unassigned manager and mismatched handoff identities', () => {
  expect(
    projectEmployeeTaskCards([reference], { ...scope, agentId: 'other-agent' }, assignments)
  ).toEqual([]);
  expect(
    projectEmployeeTaskCards(
      [{ ...reference, handoff: { ...reference.handoff!, task_id: `et-${'b'.repeat(40)}` } }],
      scope,
      assignments
    )
  ).toEqual([]);
});

it('does not invent creation time or running state for legacy receipts', () => {
  const legacy = {
    ...reference,
    createdAt: undefined,
    handoff: undefined,
    latestResult: { status: 'running', durable_state: {}, task: { name: 'Legacy task' } },
  };
  const cards = projectEmployeeTaskCards([legacy], scope, assignments);
  expect(cards[0].createdAt).toBeNull();
  expect(cards[0].handoff.admission_status).toBe('unknown');
  expect(cards[0].handoff.task_name).toBe('Legacy task');
});

it('rejects missing workspace and paths outside the canonical agent session tree before loading receipts', async () => {
  const storage = { userDataPath: '/runtime' } as any;
  await expect(
    loadEmployeeTaskCards('/runtime/agents/agle-agent/sessions/manager-session', storage, undefined)
  ).resolves.toEqual([]);
  await expect(
    loadEmployeeTaskCards('/outside/manager-session', storage, 'workspace')
  ).resolves.toEqual([]);
});
