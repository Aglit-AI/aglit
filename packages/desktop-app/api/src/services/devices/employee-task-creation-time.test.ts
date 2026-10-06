import 'reflect-metadata';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
jest.mock('../remote/remote-access-service', () => ({ RemoteAccessService: class {} }));
jest.mock('../task/task-service', () => ({ TaskService: class {} }));
jest.mock('../workspace/workspace-service', () => ({ getManagedWorkspaceDeviceAssignments: jest.fn(), getManagedWorkspaceAgent: jest.fn() }));
jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({ resolveWorkspaceScope: jest.fn() }));

import { readEmployeeTaskReference, saveEmployeeTaskReference, type EmployeeTaskReference } from './employee-task-dispatch';

const taskId = `et-${'a'.repeat(40)}`;
const initial: EmployeeTaskReference = {
  delegation: { version: 1, managerEmployeeId: 'agle', employeeId: 'miki', sourceDeviceId: 'agle-device',
    targetDeviceId: 'miki-device', workspaceId: 'workspace', agentId: 'miki-agent', originSessionId: 'manager-session',
    employeeTaskId: taskId, requestId: 'creation-request' },
  parentTaskId: 'manager-task', employeeDisplayName: 'Miki', updatedAt: '2026-09-09T00:00:00Z',
  handoff: { employee_id: 'miki', employee_name: 'Miki', task_id: taskId, task_name: 'Keep identity visible', admission_status: 'created' },
};

it('persists the first creation time through later receipt saves', async () => {
  const userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'employee-creation-time-'));
  const storage = { userDataPath } as any;
  try {
    await saveEmployeeTaskReference(storage, 'agle-agent', JSON.parse(JSON.stringify(initial)));
    await saveEmployeeTaskReference(storage, 'agle-agent', {
      ...JSON.parse(JSON.stringify(initial)), updatedAt: '2026-09-09T01:00:00Z',
      handoff: { ...initial.handoff!, admission_status: 'queued' },
    });
    const saved = await readEmployeeTaskReference(storage, 'agle-agent', taskId);
    expect(saved.createdAt).toBe('2026-09-09T00:00:00Z');
    expect(saved.updatedAt).toBe('2026-09-09T01:00:00Z');
    expect(saved.handoff?.admission_status).toBe('queued');
  } finally { await fs.rm(userDataPath, { recursive: true, force: true }); }
});

it('does not invent a creation timestamp while updating a legacy receipt', async () => {
  const userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'employee-legacy-time-'));
  const storage = { userDataPath } as any;
  try {
    const directory = path.join(userDataPath, 'employee-task-delegation', 'outbound', 'agle-agent');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${taskId}.json`), JSON.stringify(initial));
    await saveEmployeeTaskReference(storage, 'agle-agent', { ...JSON.parse(JSON.stringify(initial)), updatedAt: '2026-09-09T01:00:00Z' });
    expect((await readEmployeeTaskReference(storage, 'agle-agent', taskId)).createdAt).toBeNull();
  } finally { await fs.rm(userDataPath, { recursive: true, force: true }); }
});
