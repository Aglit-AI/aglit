import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskService } from './task-service';

describe('bundled manager cadence', () => {
  const previousDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
  const previousRoot = process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-manager-cadence-'));
    fs.mkdirSync(path.join(root, 'tasks'));
    fs.writeFileSync(
      path.join(root, 'metadata.json'),
      JSON.stringify({
        employeeTeams: [{ id: 'squad', managerDeviceId: 'manager-device' }],
        deviceAssignments: [{ agentId: 'manager', primaryLaptopDeviceId: 'manager-device' }],
        retiredTaskIds: ['weekly-retro'],
      })
    );
    fs.writeFileSync(
      path.join(root, 'tasks', 'tasks.json'),
      JSON.stringify([
        {
          id: 'standup',
          installOnManager: { teamId: 'squad', agentId: 'manager' },
          task: { name: 'Sprint', status: 'active', trigger: [] },
        },
        { id: 'weekly-retro', task: { name: 'Weekly Retro', status: 'active', trigger: [] } },
        { id: 'unrelated', task: { name: 'Unrelated', status: 'active', trigger: [] } },
      ])
    );
  });
  afterEach(() => {
    if (previousDeviceId === undefined) delete process.env.AGLIT_MANAGED_DEVICE_ID;
    else process.env.AGLIT_MANAGED_DEVICE_ID = previousDeviceId;
    if (previousRoot === undefined) delete process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT;
    else process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const service = () => Object.create(TaskService.prototype) as any;
  it('admits only the manager and excludes retired bundled tasks', () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = 'manager-device';
    expect([...service().readBundledTaskDefinitions([root]).keys()]).toEqual([
      'standup',
      'unrelated',
    ]);
    process.env.AGLIT_MANAGED_DEVICE_ID = 'engineer-device';
    expect([...service().readBundledTaskDefinitions([root]).keys()]).toEqual(['unrelated']);
  });
  it('denies restricted tasks with absent or malformed metadata while keeping unrelated tasks', () => {
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    expect(service().readBundledTaskDefinitions([root]).has('standup')).toBe(false);
    process.env.AGLIT_MANAGED_DEVICE_ID = 'manager-device';
    fs.writeFileSync(path.join(root, 'metadata.json'), '{invalid');
    const ids = service().readBundledTaskDefinitions([root]);
    expect(ids.has('standup')).toBe(false);
    expect(ids.has('unrelated')).toBe(true);
  });
  it('invalidates exact task admission when device identity changes', () => {
    const reader = service();
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = root;
    process.env.AGLIT_MANAGED_DEVICE_ID = 'manager-device';
    expect(reader.readBundledTaskForExecution('standup')?.id).toBe('standup');
    process.env.AGLIT_MANAGED_DEVICE_ID = 'engineer-device';
    expect(reader.readBundledTaskForExecution('standup')).toBeNull();
  });
  it('returns the persisted pause and chat binding over a bundled manager template', async () => {
    const reader = service();
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT = root;
    process.env.AGLIT_MANAGED_DEVICE_ID = 'manager-device';
    reader.storageManager = {
      get: jest.fn(async () => ({ status: 'paused', nextRunAt: null, chatSessionId: 'original-chat' })),
    };

    const task = await reader.getTaskForLifecycle('standup');

    expect(task).toMatchObject({
      id: 'standup',
      status: 'paused',
      nextRunAt: null,
      chatSessionId: 'original-chat',
    });
  });
});
