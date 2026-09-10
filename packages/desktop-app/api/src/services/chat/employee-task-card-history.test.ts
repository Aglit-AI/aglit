import { hydrateEmployeeTaskCards } from './employee-task-card-history';

const taskId = `et-${'a'.repeat(40)}`;
const scope = { originSessionId: 'session', employeeTaskId: taskId, employeeId: 'miki', managerEmployeeId: 'agle',
  workspaceId: 'workspace', sourceDeviceId: 'manager-device', targetDeviceId: 'employee-device', agentId: 'miki-agent' };
const initial = { delegation: scope, updatedAt: '2026-09-09T00:00:00Z', handoff: { estimated_duration_minutes: null } };
const execution = () => ({ _meta: { employeeTask: initial } }) as any;
const storage = { userDataPath: '/runtime' } as any;

it('hydrates the latest same-scope employee estimate once without employee polling', async () => {
  const latest = { ...initial, updatedAt: '2026-09-09T00:01:00Z', handoff: { estimated_duration_minutes: 45 } } as any;
  const reader = jest.fn().mockResolvedValue(latest);
  const tools = [execution(), execution()];
  await hydrateEmployeeTaskCards(tools, '/runtime/agents/agle-agent/sessions/session', storage, reader);
  expect(reader).toHaveBeenCalledTimes(1);
  expect(reader).toHaveBeenCalledWith('agle-agent', taskId);
  expect(tools[0]._meta.employeeTask.handoff.estimated_duration_minutes).toBe(45);
});

it('rejects foreign session paths, crossed device receipts, and stale receipts', async () => {
  const reader = jest.fn().mockResolvedValue({ ...initial, updatedAt: '2026-09-09T00:01:00Z', delegation: { ...scope, targetDeviceId: 'wrong-device' } });
  const tool = execution();
  await hydrateEmployeeTaskCards([tool], '/elsewhere/agents/agle-agent/sessions/session', storage, reader);
  expect(reader).not.toHaveBeenCalled();
  await hydrateEmployeeTaskCards([tool], '/runtime/agents/agle-agent/sessions/session', storage, reader);
  expect(tool._meta.employeeTask).toBe(initial);
  reader.mockResolvedValue({ ...initial, updatedAt: '2026-09-08T23:59:00Z' });
  await hydrateEmployeeTaskCards([tool], '/runtime/agents/agle-agent/sessions/session', storage, reader);
  expect(tool._meta.employeeTask).toBe(initial);
});
