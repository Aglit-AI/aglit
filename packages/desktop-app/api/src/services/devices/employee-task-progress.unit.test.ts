import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { container } from 'tsyringe';
import {
  flushEmployeeTaskProgressReports,
  reportEmployeeTaskProgress,
} from './employee-task-progress';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { DurableTaskRuntimeStore } from '../task/durable-task-runtime-store';

jest.mock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
jest.mock('../task/task-service', () => ({ TaskService: class {} }));
jest.mock('../task/durable-task-runtime-store', () => ({ DurableTaskRuntimeStore: class {} }));
jest.mock('./employee-task-binding', () => ({ assertEmployeeTaskBinding: jest.fn() }));
jest.mock('./employee-task-dispatch', () => ({ saveEmployeeTaskReference: jest.fn() }));
jest.mock('./canonical-employee-task', () => ({ ensureCanonicalManagerTask: jest.fn() }));
jest.mock('../chat/employee-report-context', () => ({ employeeReportContext: jest.fn() }));
jest.mock('../../config/remote-config', () => ({
  getPublicApiBaseUrl: () => 'https://app.aglit.dev',
}));
jest.mock('@aglit-ai/types/employee-task-delegation', () => ({
  parseEmployeeTaskDelegation: (value: unknown) => value,
}));
jest.mock('@aglit-ai/crypto/managed-device-request', () => ({
  readManagedDeviceIdentity: () => ({ deviceId: 'employee-device', privateKey: 'test' }),
  signedManagedDeviceRequest: jest.fn(),
}));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: async () => [
    { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'manager-device' },
    {
      employeeId: 'employee',
      managerEmployeeId: 'manager',
      agentId: 'employee-agent',
      primaryLaptopDeviceId: 'employee-device',
    },
  ],
}));

it('delivers fresh reports arriving during old failures without overlapping network attempts or waiting for maintenance', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'employee-outbox-'));
  const directory = path.join(root, 'employee-task-delegation', 'report-outbox');
  await fs.mkdir(directory, { recursive: true });
  const delegation = {
    workspaceId: 'workspace',
    managerEmployeeId: 'manager',
    employeeId: 'employee',
    sourceDeviceId: 'manager-device',
    targetDeviceId: 'employee-device',
    agentId: 'employee-agent',
  };
  const resolve = jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
    if (token === FileStorageManager) return { userDataPath: root } as any;
    if (token === TaskService)
      return { listTaskRuns: async () => [{ id: 'run', chatSessionId: 'chat' }] } as any;
    if (token === DurableTaskRuntimeStore)
      return { get: async () => ({ state: 'succeeded' }) } as any;
    throw new Error('Unexpected dependency');
  });
  let release!: () => void;
  let started!: () => void;
  const firstStarted = new Promise<void>(resolve => {
    started = resolve;
  });
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  const messages: string[] = [];
  let active = 0,
    maxActive = 0;
  (signedManagedDeviceRequest as jest.Mock).mockImplementation(async ({ body }) => {
    active++;
    maxActive = Math.max(maxActive, active);
    const message = body.params.arguments.message;
    messages.push(message);
    try {
      if (messages.length === 1) {
        started();
        await blocked;
      }
      if (message.startsWith('old')) throw new Error('Old undeliverable report');
      return { result: { _meta: { result: { delivered: true } } } };
    } finally {
      active--;
    }
  });
  try {
    for (let i = 0; i < 5; i++) {
      const filename = path.join(directory, `${String(i).padStart(64, '0')}.json`);
      await fs.writeFile(
        filename,
        JSON.stringify({ delegation, arguments: { message: `old${i}` } })
      );
      await fs.utimes(filename, new Date(i * 1000), new Date(i * 1000));
    }
    const flushing = flushEmployeeTaskProgressReports();
    await firstStarted;
    const task = {
      id: 'task',
      sequence: { tool: { config: { metadata: { employeeTaskDelegation: delegation } } } },
    } as any;
    expect(await reportEmployeeTaskProgress(task, 'completed', 'fresh')).toMatchObject({
      queued_for_retry: true,
    });
    expect(await reportEmployeeTaskProgress(task, 'completed', 'fresh')).toMatchObject({
      queued_for_retry: true,
    });
    release();
    await flushing;
    expect(maxActive).toBe(1);
    expect(messages.filter(message => message === 'fresh')).toHaveLength(1);
    expect(messages.indexOf('fresh')).toBe(1);
    expect(await fs.readdir(directory)).toHaveLength(5);
  } finally {
    release();
    resolve.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
